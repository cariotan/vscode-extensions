const vscode = require('vscode')
const fs = require('fs')
const path = require('path')

function activate(context)
{
	const disposable = vscode.commands.registerCommand('smartNewFile.create', async (initialValue) =>
	{
		const activeEditor = vscode.window.activeTextEditor
		const activeUri = activeEditor ? activeEditor.document.uri : null
		const activeDir = activeUri && activeUri.scheme === 'file' ? path.dirname(activeUri.fsPath) : null

		const workspaceFolder = getWorkspaceFolder(activeUri)
		const workspaceRoot = workspaceFolder ? workspaceFolder.uri.fsPath : null

		if(!workspaceRoot && !activeDir)
		{
			vscode.window.showErrorMessage('Open a folder or file before creating a new file.')
			return
		}

		const config = vscode.workspace.getConfiguration('smartNewFile')
		const ignoredList = config.get('ignoredFolders', ['node_modules', '.git', 'bin', 'obj'])
		const ignoredSet = new Set(ignoredList.map(folder => folder.toLowerCase()))

		const quickPick = vscode.window.createQuickPick()
		quickPick.title = 'Smart New File'
		quickPick.placeholder = 'Enter filename, /folder/file (root or existing folder), folder/file, or path/file$'
		quickPick.matchOnDescription = true
		quickPick.sortByLabel = false

		let cachedDirs = null
		let isDisposed = false

		const dirScanPromise = workspaceRoot
			? collectDirectories(workspaceRoot, ignoredSet)
			: Promise.resolve([])

		function buildItems(rawValue)
		{
			const input = (rawValue || '').trim()
			if(!input)
			{
				return []
			}

			// 1. Explicit workspace-root path using trailing '$'
			if(input.endsWith('$'))
			{
				if(!workspaceRoot)
				{
					return [
					{
						label: '$(error) A workspace folder is required for root ($) paths.',
						alwaysShow: true,
						isError: true
					}]
				}

				const normalized = input.slice(0, -1).trim()
				const cleaned = normalized.replace(/^\/+/, '')
				if(!cleaned)
				{
					return []
				}

				const isDirOnly = normalized.endsWith('/')
				const icon = isDirOnly ? '$(new-folder)' : '$(new-file)'
				const targetPath = path.join(workspaceRoot, cleaned)

				return [
				{
					label: `${icon} ${cleaned}`,
					description: 'Workspace root',
					alwaysShow: true,
					fullPath: targetPath,
					isDirOnly
				}]
			}

			const hasLeadingSlash = input.startsWith('/')
			const cleaned = hasLeadingSlash ? input.replace(/^\/+/, '') : input
			if(!cleaned)
			{
				return []
			}

			// 2. Plain filename (no '/' after stripping any leading '/')
			if(!cleaned.includes('/'))
			{
				if(hasLeadingSlash)
				{
					if(!workspaceRoot)
					{
						return [
						{
							label: '$(error) A workspace folder is required for root (/) paths.',
							alwaysShow: true,
							isError: true
						}]
					}

					return [
					{
						label: `$(new-file) ${cleaned}`,
						description: 'Workspace root',
						alwaysShow: true,
						fullPath: path.join(workspaceRoot, cleaned),
						isDirOnly: false
					}]
				}

				const baseDir = activeDir || workspaceRoot
				const targetPath = path.join(baseDir, cleaned)
				const relBase = workspaceRoot && activeDir
					? path.relative(workspaceRoot, activeDir).replace(/\\/g, '/')
					: ''
				const displayPath = relBase ? `${relBase}/${cleaned}` : cleaned
				const description = activeDir ? 'Relative to current file' : 'Workspace root'

				return [
				{
					label: `$(new-file) ${displayPath}`,
					description,
					alwaysShow: true,
					fullPath: targetPath,
					isDirOnly: false
				}]
			}

			// 3. Path with directory prefix -> search matching existing directories
			const isDirOnly = cleaned.endsWith('/')
			const trimmed = isDirOnly ? cleaned.slice(0, -1) : cleaned
			const lastSlash = trimmed.lastIndexOf('/')
			const dirQuery = isDirOnly ? trimmed : trimmed.slice(0, lastSlash)
			const fileName = isDirOnly ? '' : trimmed.slice(lastSlash + 1)
			const icon = isDirOnly ? '$(new-folder)' : '$(new-file)'

			const matches = workspaceRoot && cachedDirs
				? findMatchingDirectoriesFromList(cachedDirs, dirQuery).slice(0, 100)
				: []

			const seenPaths = new Set()
			const items = matches.map(relDir =>
			{
				const displayPath = fileName ? `${relDir}/${fileName}` : `${relDir}/`
				const fullPath = path.join(workspaceRoot, relDir, fileName)
				seenPaths.add(fullPath.toLowerCase())
				return {
					label: `${icon} ${displayPath}`,
					alwaysShow: true,
					fullPath,
					isDirOnly
				}
			})

			// If leading '/', also include Workspace root option (when not already in matches)
			if(hasLeadingSlash && workspaceRoot)
			{
				const rootFullPath = path.join(workspaceRoot, cleaned)
				if(!seenPaths.has(rootFullPath.toLowerCase()))
				{
					if(items.length > 0)
					{
						items.push(
						{
							label: 'Workspace root',
							kind: vscode.QuickPickItemKind.Separator
						})
					}

					items.push(
					{
						label: `${icon} ${cleaned}`,
						description: 'Workspace root',
						alwaysShow: true,
						fullPath: rootFullPath,
						isDirOnly
					})
				}
			}

			// Append the active file's relative path at the bottom for non-leading-'/' paths
			if(!hasLeadingSlash && activeDir)
			{
				const relActiveDir = workspaceRoot
					? path.relative(workspaceRoot, activeDir).replace(/\\/g, '/')
					: activeDir.replace(/\\/g, '/')

				const relativeDisplay = relActiveDir
					? `${relActiveDir}/${dirQuery}${fileName ? '/' + fileName : '/'}`
					: `${dirQuery}${fileName ? '/' + fileName : '/'}`

				if(items.length > 0)
				{
					items.push(
					{
						label: 'Relative to current file',
						kind: vscode.QuickPickItemKind.Separator
					})
				}

				items.push(
				{
					label: `${icon} ${relativeDisplay}`,
					description: 'Relative to current file',
					alwaysShow: true,
					fullPath: path.join(activeDir, dirQuery, fileName),
					isDirOnly
				})
			}

			return items
		}

		function updateItems(value)
		{
			const input = (value || '').trim()
			const hasLeadingSlash = input.startsWith('/')
			const cleaned = hasLeadingSlash ? input.replace(/^\/+/, '') : input

			if(!input || !cleaned)
			{
				quickPick.title = 'Smart New File'
			}
			else if(input.endsWith('$'))
			{
				quickPick.title = 'Smart New File: Workspace Root'
			}
			else if(!cleaned.includes('/'))
			{
				if(hasLeadingSlash)
				{
					quickPick.title = 'Smart New File: Workspace Root'
				}
				else
				{
					quickPick.title = activeDir ? 'Smart New File: Current Folder' : 'Smart New File: Workspace Root'
				}
			}
			else
			{
				quickPick.title = hasLeadingSlash
					? 'Smart New File: Match Folder or Root'
					: 'Smart New File: Match Folder'
			}

			const needsDirs = Boolean(workspaceRoot && !input.endsWith('$') && cleaned.includes('/'))
			quickPick.busy = needsDirs && cachedDirs === null
			quickPick.items = buildItems(value)
		}

		dirScanPromise.then(dirs =>
		{
			cachedDirs = dirs
			if(!isDisposed)
			{
				updateItems(quickPick.value)
			}
		})

		quickPick.onDidChangeValue(value =>
		{
			updateItems(value)
		})

		quickPick.onDidAccept(async () =>
		{
			let selected = quickPick.selectedItems[0]

			if(!selected && cachedDirs === null && workspaceRoot)
			{
				cachedDirs = await dirScanPromise
				const freshItems = buildItems(quickPick.value)
				selected = freshItems.find(item => item.fullPath)
			}

			if(!selected)
			{
				quickPick.hide()
				return
			}

			if(selected.isError)
			{
				quickPick.hide()
				vscode.window.showErrorMessage('A workspace folder is required for root (/ or $) paths.')
				return
			}

			if(!selected.fullPath)
			{
				quickPick.hide()
				return
			}

			quickPick.hide()
			await createAndOpen(selected.fullPath, selected.isDirOnly)
		})

		quickPick.onDidHide(() =>
		{
			isDisposed = true
			quickPick.dispose()
		})

		const initial = typeof initialValue === 'string' ? initialValue : ''
		updateItems(initial)
		quickPick.show()
		if(initial)
		{
			quickPick.value = initial
		}
	})

	context.subscriptions.push(disposable)
}

function getWorkspaceFolder(activeUri)
{
	if(activeUri)
	{
		const folder = vscode.workspace.getWorkspaceFolder(activeUri)
		if(folder)
		{
			return folder
		}
	}

	if(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0)
	{
		return vscode.workspace.workspaceFolders[0]
	}

	return null
}

async function collectDirectories(rootDir, ignoredSet)
{
	const dirs = []

	async function walk(currentDir, relPath)
	{
		let entries
		try
		{
			entries = await fs.promises.readdir(currentDir, { withFileTypes: true })
		}
		catch(err)
		{
			return
		}

		const subWalks = []
		for(const entry of entries)
		{
			if(!entry.isDirectory())
			{
				continue
			}

			if(ignoredSet.has(entry.name.toLowerCase()))
			{
				continue
			}

			const nextRel = relPath ? `${relPath}/${entry.name}` : entry.name
			dirs.push(nextRel)
			subWalks.push(walk(path.join(currentDir, entry.name), nextRel))
		}

		if(subWalks.length > 0)
		{
			await Promise.all(subWalks)
		}
	}

	await walk(rootDir, '')
	return dirs
}

function findMatchingDirectoriesFromList(dirs, dirQuery)
{
	const rawQuerySegments = dirQuery.split('/').filter(Boolean)
	if(rawQuerySegments.length === 0)
	{
		return []
	}

	const lowerQuerySegments = rawQuerySegments.map(segment => segment.toLowerCase())
	const bestByPath = new Map()

	for(let i = 0; i < dirs.length; i++)
	{
		const match = matchDirectory(dirs[i], rawQuerySegments, lowerQuerySegments)
		if(match)
		{
			const key = match.relDir.toLowerCase()
			const existing = bestByPath.get(key)
			if(!existing || match.matchedSegments > existing.matchedSegments)
			{
				bestByPath.set(key, match)
			}
		}
	}

	return Array.from(bestByPath.values())
		.sort((a, b) => b.matchedSegments - a.matchedSegments || a.relDir.length - b.relDir.length || a.relDir.localeCompare(b.relDir))
		.map(match => match.relDir)
}

function matchDirectory(relDir, rawQuerySegments, lowerQuerySegments)
{
	const dirSegments = relDir.toLowerCase().split('/')
	const maxK = Math.min(dirSegments.length, lowerQuerySegments.length)

	for(let k = maxK; k >= 1; k--)
	{
		const tail = dirSegments.slice(-k)
		const isFullQuery = k === lowerQuerySegments.length

		let matched = true
		for(let i = 0; i < k; i++)
		{
			if(isFullQuery && i === k - 1)
			{
				if(!tail[i].startsWith(lowerQuerySegments[i]))
				{
					matched = false
					break
				}
			}
			else if(tail[i] !== lowerQuerySegments[i])
			{
				matched = false
				break
			}
		}

		if(matched)
		{
			const remaining = rawQuerySegments.slice(k)
			const candidateDir = remaining.length > 0
				? `${relDir}/${remaining.join('/')}`
				: relDir

			return {
				relDir: candidateDir,
				matchedSegments: k
			}
		}
	}

	return null
}

async function createAndOpen(targetPath, isDirOnly)
{
	if(isDirOnly)
	{
		await fs.promises.mkdir(targetPath, { recursive: true })
		vscode.window.showInformationMessage(`Created folder: ${targetPath}`)
		return
	}

	await fs.promises.mkdir(path.dirname(targetPath), { recursive: true })

	if(!fs.existsSync(targetPath))
	{
		await fs.promises.writeFile(targetPath, '', 'utf8')
	}

	const doc = await vscode.workspace.openTextDocument(targetPath)
	await vscode.window.showTextDocument(doc)
}

function deactivate()
{
}

module.exports =
{
	activate,
	deactivate
}