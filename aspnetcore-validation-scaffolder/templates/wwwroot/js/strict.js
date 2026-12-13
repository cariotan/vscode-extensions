function showErrorBanner(message)
{
	let banner = document.createElement('div')
	Object.assign(banner.style, {
		position: 'fixed',
		inset: '0 0 auto 0',
		zIndex: '999999',
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'flex-start',
		gap: '16px',
		padding: '12px 16px',
		background: '#c00',
		color: '#fff',
		font: '14px/1.4 monospace'
	})

	let text = document.createElement('div')
	text.style.whiteSpace = 'pre-wrap'
	text.textContent = message

	let btn = document.createElement('button')
	btn.textContent = 'Dismiss'
	Object.assign(btn.style, {
		flexShrink: '0',
		padding: '4px 10px',
		border: '1px solid #fff',
		background: 'transparent',
		color: '#fff',
		font: 'inherit',
		cursor: 'pointer'
	})
	btn.addEventListener('click', () => banner.remove())

	banner.append(text, btn)
	;(document.body || document.documentElement).prepend(banner)
	return text
}

function logCallerLine(stack, textEl)
{
	if(!stack)
	{
		return
	}

	let lines = stack.split('\n')
	let callerIndex = lines[0].startsWith('Error') ? 2 : 1
	let callerFrame = lines[callerIndex]
	let match = callerFrame?.match(/(https?:\/\/[^\s)]+):(\d+):(\d+)/)
	if(!match)
	{
		return
	}

	let [, url, lineNum] = match
	fetch(url)
		.then(res => res.text())
		.then(text =>
		{
			let snippet = text.split('\n')[Number(lineNum) - 1]?.trim()
			if(snippet)
			{
				let lineText = `Line ${lineNum}: ${snippet}`
				console.error(lineText)
				textEl.textContent += `\n${lineText}`
			}
		})
		.catch(() => {})
}

function strict(obj)
{
	if(obj === null || typeof obj !== 'object')
	{
		return obj
	}

	if(Array.isArray(obj))
	{
		return obj.map(strict)
	}

	return new Proxy(obj, {
		get(target, prop, receiver)
		{
			if(typeof prop === 'string' && !(prop in target) && !prop.startsWith('_') && prop !== 'then')
			{
				let keys = Object.keys(target).join(', ')
				let message = `Property '${prop}' does not exist. Available: [${keys}]`
				let err = new Error(message)
				let textEl = showErrorBanner(message)
				logCallerLine(err.stack, textEl)
				throw err
			}

			return strict(Reflect.get(target, prop, receiver))
		}
	})
}