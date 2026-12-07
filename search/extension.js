const vscode = require('vscode')
const cp = require('child_process')
const path = require('path')
const fs = require('fs')

const SYMBOL_KIND_MAP = {
	[vscode.SymbolKind.File]: { name: 'File', icon: 'symbol-file' },
	[vscode.SymbolKind.Module]: { name: 'Module', icon: 'symbol-module' },
	[vscode.SymbolKind.Namespace]: { name: 'Namespace', icon: 'symbol-namespace' },
	[vscode.SymbolKind.Package]: { name: 'Package', icon: 'symbol-package' },
	[vscode.SymbolKind.Class]: { name: 'Class', icon: 'symbol-class' },
	[vscode.SymbolKind.Method]: { name: 'Method', icon: 'symbol-method' },
	[vscode.SymbolKind.Property]: { name: 'Property', icon: 'symbol-property' },
	[vscode.SymbolKind.Field]: { name: 'Field', icon: 'symbol-field' },
	[vscode.SymbolKind.Constructor]: { name: 'Constructor', icon: 'symbol-constructor' },
	[vscode.SymbolKind.Enum]: { name: 'Enum', icon: 'symbol-enum' },
	[vscode.SymbolKind.Interface]: { name: 'Interface', icon: 'symbol-interface' },
	[vscode.SymbolKind.Function]: { name: 'Function', icon: 'symbol-function' },
	[vscode.SymbolKind.Variable]: { name: 'Variable', icon: 'symbol-variable' },
	[vscode.SymbolKind.Constant]: { name: 'Constant', icon: 'symbol-constant' },
	[vscode.SymbolKind.String]: { name: 'String', icon: 'symbol-string' },
	[vscode.SymbolKind.Number]: { name: 'Number', icon: 'symbol-number' },
	[vscode.SymbolKind.Boolean]: { name: 'Boolean', icon: 'symbol-boolean' },
	[vscode.SymbolKind.Array]: { name: 'Array', icon: 'symbol-array' },
	[vscode.SymbolKind.Object]: { name: 'Object', icon: 'symbol-object' },
	[vscode.SymbolKind.Key]: { name: 'Key', icon: 'symbol-key' },
	[vscode.SymbolKind.Null]: { name: 'Null', icon: 'symbol-null' },
	[vscode.SymbolKind.EnumMember]: { name: 'EnumMember', icon: 'symbol-enum-member' },
	[vscode.SymbolKind.Struct]: { name: 'Struct', icon: 'symbol-struct' },
	[vscode.SymbolKind.Event]: { name: 'Event', icon: 'symbol-event' },
	[vscode.SymbolKind.Operator]: { name: 'Operator', icon: 'symbol-operator' },
	[vscode.SymbolKind.TypeParameter]: { name: 'TypeParameter', icon: 'symbol-parameter' }
}

function getSymbolInfo(kind)
{
	return SYMBOL_KIND_MAP[kind] || { name: 'Symbol', icon: 'symbol-misc' }
}

let cachedRgPathPromise = null

function getRipgrepPathAsync()
{
	if(cachedRgPathPromise) return cachedRgPathPromise

	cachedRgPathPromise = (async () =>
	{
		const exe = process.platform === 'win32' ? 'rg.exe' : 'rg'
		const possiblePaths = [
			path.join(vscode.env.appRoot, 'node_modules', '@vscode', 'ripgrep', 'bin', exe),
			path.join(vscode.env.appRoot, 'node_modules.asar.unpacked', '@vscode', 'ripgrep', 'bin', exe),
			path.join(vscode.env.appRoot, 'node_modules', 'vscode-ripgrep', 'bin', exe),
			path.join(vscode.env.appRoot, 'node_modules.asar.unpacked', 'vscode-ripgrep', 'bin', exe)
		]
		for(const p of possiblePaths)
		{
			try
			{
				await fs.promises.access(p)
				return p
			}
			catch
			{
				// Try next candidate
			}
		}
		return null
	})()

	return cachedRgPathPromise
}

function getVersionNumber(filePath)
{
	const matches = filePath.match(/v(\d+)/gi)
	if(!matches) return 0
	let max = 0
	for(let i = 0; i < matches.length; i++)
	{
		const n = parseInt(matches[i].slice(1), 10)
		if(n > max) max = n
	}
	return max
}

function createFileEntry(fsPath, relativePath, uri = null)
{
	const lastSlash = relativePath.lastIndexOf('/')
	const fileName = lastSlash !== -1 ? relativePath.slice(lastSlash + 1) : relativePath
	const lowerRelativePath = relativePath.toLowerCase()
	const lowerFileName = fileName.toLowerCase()
	const lastDot = lowerFileName.lastIndexOf('.')
	const ext = lastDot !== -1 ? lowerFileName.slice(lastDot) : ''

	return {
		uri,
		fsPath,
		relativePath,
		fileName,
		lowerFileName,
		lowerRelativePath,
		version: getVersionNumber(relativePath),
		ext
	}
}

function getEntryUri(entry)
{
	if(!entry.uri)
	{
		entry.uri = vscode.Uri.file(entry.fsPath)
	}
	return entry.uri
}

function processUri(uri)
{
	const relativePath = vscode.workspace.asRelativePath(uri).replace(/\\/g, '/')
	return createFileEntry(uri.fsPath, relativePath, uri)
}

function listFilesWithRipgrep(rgPath, rootPath, excludePatterns)
{
	return new Promise((resolve, reject) =>
	{
		const args = ['--files']
		for(const pattern of excludePatterns)
		{
			args.push('-g', `!${pattern}`)
		}

		const proc = cp.spawn(rgPath, args, { cwd: rootPath })
		const chunks = []
		let failed = false

		proc.stdout.on('data', chunk => chunks.push(chunk))
		proc.on('error', err =>
		{
			failed = true
			reject(err)
		})
		proc.on('close', code =>
		{
			if(failed) return
			if(code !== 0 && code !== 1)
			{
				reject(new Error(`ripgrep exited with code ${code}`))
				return
			}
			const output = Buffer.concat(chunks).toString('utf8')
			const lines = output.length > 0 ? output.split(/\r?\n/) : []
			resolve(lines)
		})
	})
}

// Fallback search in case ripgrep fails or isn't found
async function fallbackTextSearch(filesData, query, maxResults = 100)
{
	const results = []
	const lowerQuery = query.toLowerCase()

	for(const file of filesData)
	{
		if(results.length >= maxResults) break
		try
		{
			const content = await fs.promises.readFile(file.fsPath, 'utf8')
			// Skip binary files
			if(content.includes('\0')) continue

			const lines = content.split(/\r?\n/)
			for(let i = 0; i < lines.length; i++)
			{
				const lineText = lines[i]
				if(lineText.length > 300) continue

				const col = lineText.toLowerCase().indexOf(lowerQuery)
				if(col !== -1)
				{
					results.push({
						label: `$(search) [Text] ${lineText.trim()}`,
						description: `${file.relativePath}:${i + 1}`,
						alwaysShow: true,
						textMatchData: {
							uri: getEntryUri(file),
							line: i,
							col: col,
							len: query.length
						}
					})
					if(results.length >= maxResults) break
				}
			}
		}
		catch(e)
		{
			// Ignore unreadable files
		}
	}
	return results
}

function activate(context)
{
	let cachedFilesMap = new Map()
	let cachedFilesData = []
	let rgPath = null
	let isIndexing = false
	let backgroundInitialized = false
	let activeQuickPickRefresh = null

	const cacheFilePath = context.storageUri
		? path.join(context.storageUri.fsPath, 'files-cache.json')
		: null

	function notifyActiveQuickPick()
	{
		if(activeQuickPickRefresh)
		{
			activeQuickPickRefresh()
		}
	}

	function setCachedFiles(entries)
	{
		const map = new Map()
		for(let i = 0; i < entries.length; i++)
		{
			map.set(entries[i].fsPath, entries[i])
		}
		cachedFilesMap = map
		cachedFilesData = entries
		notifyActiveQuickPick()
	}

	async function hydrateFromDiskCache()
	{
		if(!cacheFilePath) return
		const folders = vscode.workspace.workspaceFolders
		if(!folders || folders.length === 0) return

		try
		{
			const raw = await fs.promises.readFile(cacheFilePath, 'utf8')
			const parsed = JSON.parse(raw)
			const currentRoots = folders.map(f => f.uri.fsPath)

			if(
				!parsed ||
				!Array.isArray(parsed.roots) ||
				!Array.isArray(parsed.files) ||
				parsed.roots.length !== currentRoots.length ||
				parsed.roots.some((r, idx) => r !== currentRoots[idx])
			)
			{
				return
			}

			// Only hydrate if a fresh scan hasn't already populated newer data
			if(cachedFilesData.length > 0) return

			const entries = new Array(parsed.files.length)
			for(let i = 0; i < parsed.files.length; i++)
			{
				const [fsPath, relativePath] = parsed.files[i]
				entries[i] = createFileEntry(fsPath, relativePath)
			}
			setCachedFiles(entries)
		}
		catch
		{
			// Cache miss or corrupt cache is harmless
		}
	}

	async function saveDiskCache(entries)
	{
		if(!cacheFilePath) return
		const folders = vscode.workspace.workspaceFolders
		if(!folders || folders.length === 0) return

		try
		{
			await fs.promises.mkdir(path.dirname(cacheFilePath), { recursive: true })
			const payload = {
				roots: folders.map(f => f.uri.fsPath),
				files: entries.map(e => [e.fsPath, e.relativePath])
			}
			await fs.promises.writeFile(cacheFilePath, JSON.stringify(payload), 'utf8')
		}
		catch
		{
			// Ignore cache write errors
		}
	}

	async function refreshFiles()
	{
		isIndexing = true
		const config = vscode.workspace.getConfiguration('customSearch')
		const excludePatterns = config.get('excludePatterns', [])
		const folders = vscode.workspace.workspaceFolders

		try
		{
			if(!rgPath)
			{
				rgPath = await getRipgrepPathAsync()
			}

			const canUseRipgrep = rgPath && folders && folders.length > 0 && folders.every(f => f.uri.scheme === 'file')

			if(canUseRipgrep)
			{
				const isMultiRoot = folders.length > 1
				const folderResults = await Promise.all(
					folders.map(async folder =>
					{
						const rootPath = folder.uri.fsPath
						const lines = await listFilesWithRipgrep(rgPath, rootPath, excludePatterns)
						const prefix = isMultiRoot ? `${folder.name}/` : ''
						const entries = []
						for(let i = 0; i < lines.length; i++)
						{
							const rawLine = lines[i]
							if(!rawLine) continue
							const normalizedRel = rawLine.replace(/\\/g, '/')
							const relativePath = prefix ? `${prefix}${normalizedRel}` : normalizedRel
							const fullPath = path.join(rootPath, rawLine)
							entries.push(createFileEntry(fullPath, relativePath))
						}
						return entries
					})
				)

				const allEntries = folderResults.length === 1 ? folderResults[0] : folderResults.flat()
				isIndexing = false
				setCachedFiles(allEntries)
				saveDiskCache(allEntries)
				return
			}
		}
		catch(err)
		{
			console.error('[CustomSearch] Ripgrep file scan failed, falling back to findFiles:', err)
		}

		try
		{
			const excludeGlob = excludePatterns.length > 0 ? `{${excludePatterns.join(',')}}` : null
			const files = await vscode.workspace.findFiles('**/*', excludeGlob)
			const entries = files.map(processUri)
			isIndexing = false
			setCachedFiles(entries)
			saveDiskCache(entries)
		}
		catch(err)
		{
			console.error('[CustomSearch] File scan error:', err)
			isIndexing = false
			notifyActiveQuickPick()
		}
	}

	function initBackground()
	{
		if(backgroundInitialized) return
		backgroundInitialized = true

		// Hydrate warm cache from disk immediately, then refresh in parallel
		hydrateFromDiskCache()
		refreshFiles()

		const watcher = vscode.workspace.createFileSystemWatcher('**/*')
		watcher.onDidCreate(uri =>
		{
			const relativePath = vscode.workspace.asRelativePath(uri).replace(/\\/g, '/')

			if(relativePath.includes('/bin/') || relativePath.includes('/obj/') || relativePath.includes('node_modules') || relativePath.includes('/.git/'))
			{
				return
			}

			if(!cachedFilesMap.has(uri.fsPath))
			{
				const entry = createFileEntry(uri.fsPath, relativePath, uri)
				cachedFilesMap.set(uri.fsPath, entry)
				cachedFilesData.push(entry)
			}
		})
		watcher.onDidDelete(uri =>
		{
			if(cachedFilesMap.delete(uri.fsPath))
			{
				cachedFilesData = cachedFilesData.filter(f => f.fsPath !== uri.fsPath)
			}
		})

		context.subscriptions.push(watcher)
	}

	// Register command immediately so activate() completes in <1ms
	const disposable = vscode.commands.registerCommand('customSearch.start', () =>
	{
		if(!backgroundInitialized)
		{
			initBackground()
		}

		const quickPick = vscode.window.createQuickPick()
		quickPick.placeholder = 'Type to search files and symbols, ? for text, > for commands, or / for new file...'
		quickPick.matchOnDescription = true
		quickPick.matchOnDetail = true
		quickPick.sortByLabel = false // Prevents VS Code from overriding custom sort order

		const config = vscode.workspace.getConfiguration('customSearch')
		const rawHigh = config.get('highPriorityExtensions', [])
		const rawLow = config.get('lowPriorityExtensions', [])
		const excludePatterns = config.get('excludePatterns', [])

		const highPriorityExts = new Set(rawHigh.map(e => e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
		const lowPriorityExts = new Set(rawLow.map(e => e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))

		let rgTimeout = null
		let symbolTimeout = null
		let symbolCancelSource = null
		let symbolSearchInFlight = false
		let currentRgProcess = null
		let lastFileItems = [] // Stores the last non-empty file search results

		function updateFileResults(value)
		{
			const terms = value.trim().toLowerCase().split(/\s+/).filter(Boolean)
			const rawQueryWithoutSpaces = value.trim().toLowerCase().replace(/\s+/g, '')

			const matched = []
			for(let i = 0; i < cachedFilesData.length; i++)
			{
				const file = cachedFilesData[i]
				if(terms.length === 0)
				{
					matched.push({ file, exactScore: 0 })
					continue
				}

				const lowerPath = file.lowerRelativePath
				let allMatch = true
				for(let t = 0; t < terms.length; t++)
				{
					if(!lowerPath.includes(terms[t]))
					{
						allMatch = false
						break
					}
				}
				if(!allMatch) continue

				const lowerName = file.lowerFileName
				let exactScore = 1
				if(lowerName === rawQueryWithoutSpaces) exactScore = 5
				else if(lowerName.startsWith(rawQueryWithoutSpaces)) exactScore = 4
				else if(lowerName.includes(rawQueryWithoutSpaces)) exactScore = 3
				else if(terms.every(term => lowerName.includes(term))) exactScore = 2

				matched.push({ file, exactScore })
			}

			matched.sort((a, b) =>
			{
				if(a.exactScore !== b.exactScore) return b.exactScore - a.exactScore

				const priorityA = highPriorityExts.has(a.file.ext) ? 1 : (lowPriorityExts.has(a.file.ext) ? -1 : 0)
				const priorityB = highPriorityExts.has(b.file.ext) ? 1 : (lowPriorityExts.has(b.file.ext) ? -1 : 0)

				if(priorityA !== priorityB) return priorityB - priorityA
				return b.file.version - a.file.version
			})

			const topFiles = matched.slice(0, 100)
			const fileItems = topFiles.map(({ file }) => ({
				label: `$(file) [File] ${file.fileName}`,
				description: file.relativePath,
				alwaysShow: true,
				fileEntry: file
			}))

			// Keep previous file results if current query yields no file matches
			if(fileItems.length > 0)
			{
				lastFileItems = fileItems
			}
			const activeFileItems = fileItems.length > 0 ? fileItems : lastFileItems

			if(activeFileItems.length > 0)
			{
				quickPick.items = [
					{ label: 'Files', kind: vscode.QuickPickItemKind.Separator },
					...activeFileItems
				]
			}
			else
			{
				quickPick.items = []
			}

			quickPick.busy = (cachedFilesData.length === 0 && isIndexing) || symbolSearchInFlight

			return { terms, rawQueryWithoutSpaces, activeFileItems }
		}

		activeQuickPickRefresh = () =>
		{
			const val = quickPick.value
			const trimmed = val.trim()
			if(trimmed.startsWith('?') || trimmed.endsWith('?') || trimmed.startsWith('>') || trimmed.endsWith('>') || trimmed.startsWith('/') || trimmed.endsWith('/'))
			{
				return
			}
			updateFileResults(val)
		}

		quickPick.onDidChangeValue(async (value) =>
		{
			if(rgTimeout) clearTimeout(rgTimeout)
			if(symbolTimeout) clearTimeout(symbolTimeout)
			if(symbolCancelSource)
			{
				symbolCancelSource.cancel()
				symbolCancelSource.dispose()
				symbolCancelSource = null
			}
			symbolSearchInFlight = false
			if(currentRgProcess)
			{
				currentRgProcess.kill()
				currentRgProcess = null
			}

			const trimmedValue = value.trim()

			// --- / Smart New File Mode (supports /query or query/) ---
			if(trimmedValue.startsWith('/') || trimmedValue.endsWith('/'))
			{
				const newFileQuery = trimmedValue.replace(/^\/+|\/+$/g, '').trim()
				quickPick.hide()
				vscode.commands.executeCommand('smartNewFile.create', newFileQuery).then(undefined, err =>
				{
					console.error('[CustomSearch] Failed to invoke smartNewFile.create:', err)
					vscode.window.showErrorMessage('Smart New File extension is not available.')
				})
				return
			}

			// --- > Command Palette Mode (supports >query or query>) ---
			if(trimmedValue.startsWith('>') || trimmedValue.endsWith('>'))
			{
				const cmdQuery = trimmedValue.replace(/^>+|>+$/g, '').trim()
				quickPick.hide()
				vscode.commands.executeCommand('workbench.action.quickOpen', `>${cmdQuery}`)
				return
			}

			// --- ? Text Search Mode (supports ?query or query?) ---
			if(trimmedValue.startsWith('?') || trimmedValue.endsWith('?'))
			{
				const searchQuery = trimmedValue.replace(/^\?+|\?+$/g, '').trim()
				const folders = vscode.workspace.workspaceFolders

				if(!folders || searchQuery.length === 0)
				{
					quickPick.items = []
					quickPick.busy = false
					return
				}

				const rootPath = folders[0].uri.fsPath
				quickPick.busy = true

				rgTimeout = setTimeout(async () =>
				{
					if(!rgPath)
					{
						rgPath = await getRipgrepPathAsync()
					}

					// If ripgrep binary wasn't found, use the Node fallback immediately
					if(!rgPath)
					{
						const fallbackItems = await fallbackTextSearch(cachedFilesData, searchQuery, 100)
						if(quickPick.value === value)
						{
							quickPick.busy = false
							quickPick.items = fallbackItems.length > 0
								? [{ label: 'Text Matches', kind: vscode.QuickPickItemKind.Separator }, ...fallbackItems]
								: []
						}
						return
					}

					const args = [
						'--vimgrep',
						'--fixed-strings',
						'--smart-case',
						'--max-count', '50',
						'--max-columns', '300'
					]

					for(const pattern of excludePatterns)
					{
						args.push('-g', `!${pattern}`)
					}
					args.push('--', searchQuery, '.')

					const proc = cp.spawn(rgPath, args, { cwd: rootPath })
					currentRgProcess = proc

					let stdout = ''
					let killedEarly = false

					proc.stdout.on('data', data =>
					{
						stdout += data.toString()
						if(!killedEarly && stdout.split('\n').length > 100)
						{
							killedEarly = true
							proc.kill()
						}
					})

					proc.on('close', async (code) =>
					{
						if(currentRgProcess !== proc) return

						const lines = stdout.split(/\r?\n/).filter(Boolean).slice(0, 100)
						let textItems = lines.map(line =>
						{
							// Match Windows drive letters (e.g. C:\...) or relative paths
							const match = line.match(/^(.+?):(\d+):(\d+):(.*)$/)
							if(!match) return null

							const [, file, lineStr, colStr, text] = match
							const lineNum = parseInt(lineStr, 10) - 1
							const colNum = parseInt(colStr, 10) - 1
							const normalizedFile = file.replace(/^\.[\\/]/, '').replace(/\\/g, '/')

							return {
								label: `$(search) [Text] ${text.trim()}`,
								description: `${normalizedFile}:${lineStr}`,
								alwaysShow: true,
								textMatchData: {
									uri: vscode.Uri.file(path.isAbsolute(file) ? file : path.join(rootPath, file)),
									line: lineNum,
									col: colNum,
									len: searchQuery.length
								}
							}
						}).filter(Boolean)

						// If rg failed or returned 0 items because of glob/path issues, try fallback
						if(textItems.length === 0 && code !== 0 && code !== 1)
						{
							textItems = await fallbackTextSearch(cachedFilesData, searchQuery, 100)
						}

						if(quickPick.value === value)
						{
							quickPick.busy = false
							quickPick.items = textItems.length > 0
								? [{ label: 'Text Matches', kind: vscode.QuickPickItemKind.Separator }, ...textItems]
								: []
						}
					})

					proc.on('error', async (err) =>
					{
						console.error('[CustomSearch] Ripgrep error, using fallback:', err)
						const fallbackItems = await fallbackTextSearch(cachedFilesData, searchQuery, 100)
						if(quickPick.value === value)
						{
							quickPick.busy = false
							quickPick.items = fallbackItems.length > 0
								? [{ label: 'Text Matches', kind: vscode.QuickPickItemKind.Separator }, ...fallbackItems]
								: []
						}
					})
				}, 120)

				return
			}
			// --- END: ? Text Search Mode ---

			// 1. Process files immediately
			const { terms, rawQueryWithoutSpaces, activeFileItems } = updateFileResults(value)

			// 2. Fetch and apply the same scoring logic to symbols (debounced)
			if(terms.length > 0)
			{
				symbolSearchInFlight = true
				quickPick.busy = true
				symbolTimeout = setTimeout(async () =>
				{
					const cancelSource = new vscode.CancellationTokenSource()
					symbolCancelSource = cancelSource

					try
					{
						const providerQuery = terms[0] || ''
						const symbols = await vscode.commands.executeCommand(
							'vscode.executeWorkspaceSymbolProvider',
							providerQuery
						)

						if(cancelSource.token.isCancellationRequested || quickPick.value !== value)
						{
							return
						}

						if(symbols && symbols.length > 0)
						{
							const filteredSymbols = symbols
								.map(sym =>
								{
									const relativePath = vscode.workspace.asRelativePath(sym.location.uri)
									const lowerName = sym.name.toLowerCase()
									const searchableTarget = `${lowerName} ${(sym.containerName || '').toLowerCase()} ${relativePath.toLowerCase()}`

									const allTermsMatch = terms.every(term => searchableTarget.includes(term))
									if(!allTermsMatch) return { sym, matched: false }

									let exactScore = 0
									if(lowerName === rawQueryWithoutSpaces) exactScore = 5
									else if(lowerName.startsWith(rawQueryWithoutSpaces)) exactScore = 4
									else if(lowerName.includes(rawQueryWithoutSpaces)) exactScore = 3
									else if(terms.every(term => lowerName.includes(term))) exactScore = 2
									else exactScore = 1

									return {
										sym,
										relativePath,
										exactScore,
										matched: true
									}
								})
								.filter(item => item.matched)
								.sort((a, b) =>
								{
									if(a.exactScore !== b.exactScore) return b.exactScore - a.exactScore

									return getVersionNumber(b.relativePath) - getVersionNumber(a.relativePath)
								})
								.slice(0, 100)

							const symbolItems = filteredSymbols.map(item =>
							{
								const symInfo = getSymbolInfo(item.sym.kind)
								return {
									label: `$(${symInfo.icon}) [${symInfo.name}] ${item.sym.name}`,
									description: item.relativePath,
									detail: item.sym.containerName,
									alwaysShow: true,
									symbolData: item.sym
								}
							})

							if(quickPick.value === value)
							{
								const combined = []
								if(symbolItems.length > 0)
								{
									combined.push({ label: 'Symbols', kind: vscode.QuickPickItemKind.Separator })
									combined.push(...symbolItems)
								}
								if(activeFileItems.length > 0)
								{
									combined.push({ label: 'Files', kind: vscode.QuickPickItemKind.Separator })
									combined.push(...activeFileItems)
								}
								quickPick.items = combined
							}
						}
					}
					catch(err)
					{
						console.error('[CustomSearch] Symbol search error:', err)
					}
					finally
					{
						if(quickPick.value === value)
						{
							symbolSearchInFlight = false
							quickPick.busy = cachedFilesData.length === 0 && isIndexing
						}
					}
				}, 120)
			}
		})

		quickPick.onDidAccept(async () =>
		{
			const selection = quickPick.selectedItems[0]
			quickPick.hide()

			if(!selection) return

			if(selection.fileEntry)
			{
				const doc = await vscode.workspace.openTextDocument(getEntryUri(selection.fileEntry))
				await vscode.window.showTextDocument(doc)
			}
			else if(selection.symbolData)
			{
				const range = selection.symbolData.location.range
				const doc = await vscode.workspace.openTextDocument(selection.symbolData.location.uri)
				const editor = await vscode.window.showTextDocument(doc, { selection: range })
				editor.revealRange(range, vscode.TextEditorRevealType.InCenter)
			}
			else if(selection.textMatchData)
			{
				const { uri, line, col, len } = selection.textMatchData
				const startPos = new vscode.Position(line, col)
				const endPos = new vscode.Position(line, col + len)
				const range = new vscode.Range(startPos, endPos)

				const doc = await vscode.workspace.openTextDocument(uri)
				const editor = await vscode.window.showTextDocument(doc, { selection: range })
				editor.revealRange(range, vscode.TextEditorRevealType.InCenter)
			}
		})

		quickPick.onDidHide(() =>
		{
			activeQuickPickRefresh = null
			if(rgTimeout) clearTimeout(rgTimeout)
			if(symbolTimeout) clearTimeout(symbolTimeout)
			if(symbolCancelSource)
			{
				symbolCancelSource.cancel()
				symbolCancelSource.dispose()
			}
			if(currentRgProcess) currentRgProcess.kill()
			quickPick.dispose()
		})

		if(cachedFilesData.length === 0 && isIndexing)
		{
			quickPick.busy = true
		}

		quickPick.show()
	})

	const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101)
	statusBarItem.text = '$(search)'
	statusBarItem.tooltip = 'Custom Search: Files or Symbols'
	statusBarItem.command = 'customSearch.start'
	statusBarItem.show()

	context.subscriptions.push(disposable, statusBarItem)

	// Defer background initialization so activate() returns immediately
	setImmediate(initBackground)
}

function deactivate()
{
}

module.exports = {
	activate,
	deactivate
}
