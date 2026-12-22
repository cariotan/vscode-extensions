(() =>
{
	let banner = null
	let timer = null

	function showBanner()
	{
		if(banner)
		{
			return
		}
		banner = document.createElement('div')
		banner.textContent = 'Live reload disconnected. Reconnecting...'
		banner.style.cssText = 'position:fixed;inset:0 0 auto;background:#d32f2f;color:#fff;padding:8px;text-align:center;font:14px sans-serif;z-index:9999;'
		document.body.appendChild(banner)
	}

	function hideBanner()
	{
		if(banner)
		{
			banner.remove()
			banner = null
		}
	}

	function connect()
	{
		clearTimeout(timer)

		const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
		const ws = new WebSocket(`${protocol}//${window.location.host}/ws-reload`)

		ws.onopen = () =>
		{
			hideBanner()
		}

		ws.onmessage = (event) =>
		{
			if(event.data === 'reload')
			{
				window.location.reload()
			}
		}

		ws.onclose = () =>
		{
			showBanner()
			timer = setTimeout(connect, 1000)
		}
	}

	connect()
})()
