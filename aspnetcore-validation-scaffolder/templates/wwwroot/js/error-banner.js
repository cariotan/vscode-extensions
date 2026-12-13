(function()
{
	let hasShownError = false
	let validationBanner = null
	const origWarn = console.warn
	const origError = console.error

	function createBanner(text, id = 'alpine-err-banner', onDismiss = null)
	{
		const style = document.createElement('style')
		style.textContent = `
			#${id}
			{
				position: fixed;
				inset: 0 0 auto 0;
				z-index: 999999;
				background: #b91c1c;
				color: #fff;
				padding: 12px 16px;
				font: 13px/1.4 monospace;
				box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
				display: flex;
				justify-content: space-between;
				align-items: flex-start;
				gap: 16px;
				max-height: 50vh;
				overflow: auto;

				& pre
				{
					margin: 0;
					white-space: pre-wrap;
					word-break: break-word;
				}

				& button
				{
					background: rgba(0, 0, 0, 0.25);
					color: #fff;
					border: 1px solid rgba(255, 255, 255, 0.4);
					border-radius: 4px;
					padding: 4px 8px;
					cursor: pointer;
					font: inherit;
					flex-shrink: 0;

					&:hover
					{
						background: rgba(0, 0, 0, 0.4);
					}
				}
			}
		`

		const banner = document.createElement('div')
		banner.id = id

		const pre = document.createElement('pre')
		pre.textContent = text

		const remove = function()
		{
			banner.remove()
			style.remove()
			if(onDismiss)
			{
				onDismiss()
			}
		}

		const btn = document.createElement('button')
		btn.textContent = 'Dismiss'
		btn.onclick = remove

		banner.append(pre, btn)

		const mount = function()
		{
			document.head.appendChild(style)
			document.body.prepend(banner)
		}

		if(document.body)
		{
			mount()
		}
		else
		{
			window.addEventListener('DOMContentLoaded', mount)
		}

		return { pre, remove }
	}

	function showBanner(text)
	{
		return createBanner(text).pre
	}

	window.showValidationErrorBanner = function(text)
	{
		if(validationBanner)
		{
			validationBanner.pre.textContent = text
			return
		}

		validationBanner = createBanner(text, 'validation-err-banner', function()
		{
			validationBanner = null
		})
	}

	window.clearValidationErrorBanner = function()
	{
		if(validationBanner)
		{
			validationBanner.remove()
			validationBanner = null
		}
	}

	function cleanFileUrl(url)
	{
		if(!url)
		{
			return ''
		}
		try
		{
			const parsed = new URL(url, location.href)
			return parsed.pathname.replace(/^\//, '')
		}
		catch
		{
			return url
		}
	}

	async function fetchCodeSnippet(url, lineno, colno)
	{
		if(!url || !lineno)
		{
			return ''
		}
		try
		{
			const res = await fetch(url)
			if(!res.ok)
			{
				return ''
			}

			const lines = (await res.text()).split('\n')
			const start = Math.max(0, lineno - 3)
			const end = Math.min(lines.length, lineno + 2)
			const gutterWidth = String(end).length
			const snippet = []

			for(let i = start; i < end; i++)
			{
				const num = i + 1
				const marker = num === lineno ? '>' : ' '
				const lineText = lines[i].replace(/\t/g, '    ')
				snippet.push(`${marker} ${String(num).padStart(gutterWidth)} | ${lineText}`)

				if(num === lineno && colno)
				{
					const rawBefore = lines[i].slice(0, Math.max(0, colno - 1))
					const expandedLen = rawBefore.replace(/\t/g, '    ').length
					const pad = ' '.repeat(gutterWidth + 5 + expandedLen)
					snippet.push(`${pad}^`)
				}
			}

			return snippet.join('\n')
		}
		catch
		{
			return ''
		}
	}

	function showRuntimeError(message, filename, lineno, colno, stack)
	{
		if(hasShownError)
		{
			return
		}
		hasShownError = true

		const shortFile = cleanFileUrl(filename)
		const locationLine = shortFile
			? `Location: ${shortFile}:${lineno || 0}:${colno || 0}`
			: ''

		const stackLines = stack
			? stack.split('\n').slice(1, 5).join('\n')
			: ''

		const parts = [message, locationLine, stackLines].filter(Boolean)
		const pre = showBanner(parts.join('\n\n'))

		if(filename && lineno)
		{
			fetchCodeSnippet(filename, lineno, colno).then(function(snippet)
			{
				if(snippet)
				{
					const updated = [message, locationLine, snippet, stackLines].filter(Boolean)
					pre.textContent = updated.join('\n\n')
				}
			})
		}
	}

	function handleLog(args)
	{
		if(hasShownError)
		{
			return
		}

		const firstArg = typeof args[0] === 'string' ? args[0] : ''
		if(firstArg.includes('Alpine Expression Error:'))
		{
			hasShownError = true

			const el = args.find(function(arg)
			{
				return arg instanceof Element
			})

			if(el)
			{
				const match = firstArg.match(/Expression: "([\s\S]+?)"/)
				const expression = match ? match[1].trim() : ''

				const directives = Array.from(el.attributes).filter(function(attr)
				{
					const isAlpine =
						attr.name.startsWith('x-') ||
						attr.name.startsWith(':') ||
						attr.name.startsWith('$') ||
						attr.name.startsWith('$$') ||
						attr.name.startsWith('$$$') ||
						attr.name.startsWith('@')

					return isAlpine && expression && attr.value.includes(expression)
				})

				if(directives.length)
				{
					const label = directives.map(function(d)
					{
						return `${d.name}='${d.value}'`
					}).join(', ')

					args[0] = firstArg.replace(
						'Alpine Expression Error:',
						`Alpine Expression Error (<${el.tagName.toLowerCase()} ${label}>):`
					)
				}
			}

			const formatted = Array.from(args).map(function(arg)
			{
				if(arg instanceof Error)
				{
					return arg.message
				}
				if(typeof arg === 'object' && arg !== null)
				{
					return ''
				}
				return String(arg)
			}).filter(Boolean).join('\n').trim()

			showBanner(formatted)
		}
	}

	console.warn = function(...args)
	{
		handleLog(args)
		origWarn.apply(console, args)
	}

	console.error = function(...args)
	{
		handleLog(args)
		origError.apply(console, args)
	}

	window.addEventListener('error', function(event)
	{
		const msg = event.message || (event.error && event.error.message) || 'Uncaught Error'
		const stack = event.error && event.error.stack ? event.error.stack : ''
		showRuntimeError(msg, event.filename, event.lineno, event.colno, stack)
	})

	window.addEventListener('unhandledrejection', function(event)
	{
		const reason = event.reason
		const msg = reason instanceof Error
			? `Unhandled Promise Rejection: ${reason.message}`
			: `Unhandled Promise Rejection: ${String(reason)}`
		const stack = reason instanceof Error && reason.stack ? reason.stack : ''
		const match = stack.match(/\(?([^\s()]+):(\d+):(\d+)\)?/)

		showRuntimeError(
			msg,
			match ? match[1] : '',
			match ? Number(match[2]) : 0,
			match ? Number(match[3]) : 0,
			stack
		)
	})
})()
