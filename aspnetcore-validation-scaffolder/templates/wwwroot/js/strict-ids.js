function strict(obj)
{
	return obj
}

let ids = new Proxy({},
{
	get(target, prop)
	{
		return typeof prop === 'string' ? document.getElementById(prop) : undefined
	}
})
