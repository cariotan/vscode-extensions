let ids = new Proxy({},
	{
		get(target, prop)
		{
			if(typeof prop !== 'string')
			{
				return undefined
			}

			let el = document.getElementById(prop)

			if(!el)
			{
				let available = [...document.querySelectorAll('[id]')].map(x => x.id).join(', ')
				throw new Error(`Element with id '${prop}' does not exist. Available: [${available}]`)
			}

			return el
		}
	}
)