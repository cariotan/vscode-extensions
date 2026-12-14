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
		quickPick.placeholder = 'Enter filename, /root/path/file (or path/file$), or folder/path/file'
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

			// 1. Root-relative path using leading '/' or trailing '$'
			if(input.startsWith('/') || input.endsWith('$'))
			{
				if(!workspaceRoot)
				{
					return [
					{
						label: '$(error) A workspace folder is required for root (/ or $) paths.',
						alwaysShow: true,
						isError: true
					}]
				}

				const normalized = input.endsWith('$') ? input.slice(0, -1).trim() : input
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

			// 2. Plain filename (no '/') -> create next to active file (or workspace root)
			if(!input.includes('/'))
			{
				const baseDir = activeDir || workspaceRoot
				const targetPath = path.join(baseDir, input)
				const relBase = workspaceRoot && activeDir
					? path.relative(workspaceRoot, activeDir).replace(/\\/g, '/')
					: ''
				const displayPath = relBase ? `${relBase}/${input}` : input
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

			// 3. Relative path with directory prefix -> search matching directories
			const isDirOnly = input.endsWith('/')
			const trimmed = isDirOnly ? input.slice(0, -1) : input
			const lastSlash = trimmed.lastIndexOf('/')
			const dirQuery = isDirOnly ? trimmed : trimmed.slice(0, lastSlash)
			const fileName = isDirOnly ? '' : trimmed.slice(lastSlash + 1)
			const icon = isDirOnly ? '$(new-folder)' : '$(new-file)'

			const matches = workspaceRoot && cachedDirs
				? findMatchingDirectoriesFromList(cachedDirs, dirQuery).slice(0, 100)
				: []

			const items = matches.map(relDir =>
			{
				const displayPath = fileName ? `${relDir}/${fileName}` : `${relDir}/`
				return {
					label: `${icon} ${displayPath}`,
					alwaysShow: true,
					fullPath: path.join(workspaceRoot, relDir, fileName),
					isDirOnly
				}
			})

			// Append the active file's relative path at the bottom
			if(activeDir)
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
			const needsDirs = Boolean(workspaceRoot && input.includes('/') && !input.startsWith('/') && !input.endsWith('$'))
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
		quickPick.value = initial
		updateItems(initial)
		quickPick.show()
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