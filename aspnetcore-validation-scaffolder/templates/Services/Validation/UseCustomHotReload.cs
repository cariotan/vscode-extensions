using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Reflection.Metadata;
using System.Text.Json;

// Register your handler at the assembly level
[assembly: MetadataUpdateHandler(typeof(StaticMethods))]
static partial class StaticMethods
{
	private sealed class HotReloadClient(WebSocket socket)
	{
		public WebSocket Socket { get; } = socket;
		public SemaphoreSlim SendLock { get; } = new(1, 1);
	}

	private static readonly ConcurrentDictionary<Guid, HotReloadClient> _activeSockets = new();
	private static readonly ConcurrentDictionary<string, string> _activeValidationErrors = new(StringComparer.Ordinal);

	public static event Action? OnHotReloadApplied;

	// Called before changes are applied
	public static void ClearCache(Type[]? _)
	{
		// Clear any cached instances or state here
	}

	// Called after changes are applied
	public static void UpdateApplication(Type[]? _)
	{
		OnHotReloadApplied?.Invoke();
	}

	public static void ReportValidationError(string source, string title, string message)
	{
		_activeValidationErrors[source] = $"{title}{Environment.NewLine}{Environment.NewLine}{message}";
		_ = Task.Run(BroadcastValidationStateAsync);
	}

	public static void ClearValidationError(string source)
	{
		if(_activeValidationErrors.TryRemove(source, out _))
		{
			_ = Task.Run(BroadcastValidationStateAsync);
		}
	}

	private static string BuildValidationPayload()
	{
		if(_activeValidationErrors.IsEmpty)
		{
			return JsonSerializer.Serialize(new { type = "validation-clear" });
		}

		var combined = string.Join(
			$"{Environment.NewLine}{Environment.NewLine}{new string('-', 60)}{Environment.NewLine}{Environment.NewLine}",
			_activeValidationErrors.OrderBy(kvp => kvp.Key, StringComparer.Ordinal).Select(kvp => kvp.Value));

		return JsonSerializer.Serialize(new { type = "validation-error", message = combined });
	}

	private static async Task SendToClientAsync(HotReloadClient client, ArraySegment<byte> segment)
	{
		if(client.Socket.State != WebSocketState.Open)
		{
			return;
		}

		var acquired = false;
		try
		{
			await client.SendLock.WaitAsync();
			acquired = true;

			if(client.Socket.State == WebSocketState.Open)
			{
				await client.Socket.SendAsync(segment, WebSocketMessageType.Text, true, CancellationToken.None);
			}
		}
		catch(WebSocketException)
		{
		}
		catch(ObjectDisposedException)
		{
		}
		finally
		{
			if(acquired)
			{
				try
				{
					client.SendLock.Release();
				}
				catch(ObjectDisposedException)
				{
				}
			}
		}
	}

	private static Task BroadcastMessageAsync(string message)
	{
		var bytes = Encoding.UTF8.GetBytes(message);
		var segment = new ArraySegment<byte>(bytes);
		var tasks = _activeSockets.Values.Select(client => SendToClientAsync(client, segment));
		return Task.WhenAll(tasks);
	}

	private static Task BroadcastValidationStateAsync()
	{
		return BroadcastMessageAsync(BuildValidationPayload());
	}

	public static void UseCustomHotReload(this WebApplication app)
	{
		if(app.Environment.IsDevelopment())
		{
			app.UseWebSockets();

			// Shared broadcast method
			async Task broadcastReloadAsync()
			{
				Console.WriteLine("[LiveReload] Broadcasting reload signal to active clients.");
				await BroadcastMessageAsync("reload");
			}

			// 1. Hook into C# Hot Reload
			OnHotReloadApplied += () =>
			{
				Console.WriteLine("[LiveReload] C# Hot Reload applied.");
				_ = Task.Run(broadcastReloadAsync);
			};

			// 2. Hook into wwwroot (.js and .css) changes
			var webRootPath = app.Environment.WebRootPath ?? Path.Combine(app.Environment.ContentRootPath, "wwwroot");
			if(Directory.Exists(webRootPath))
			{
				var watcher = new FileSystemWatcher(webRootPath)
				{
					IncludeSubdirectories = true,
					EnableRaisingEvents = true,
					NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.CreationTime
				};

				// Watch only .js and .css files
				watcher.Filters.Add("*.js");
				watcher.Filters.Add("*.css");

				CancellationTokenSource? debounceCts = null;
				var debounceLock = new object();

				void OnFileChanged(object sender, FileSystemEventArgs e)
				{
					// Debounce to prevent multiple reloads from a single IDE save operation
					lock(debounceLock)
					{
						debounceCts?.Cancel();
						debounceCts?.Dispose();
						debounceCts = new CancellationTokenSource();
						var token = debounceCts.Token;

						_ = Task.Run(async () =>
						{
							try
							{
								await Task.Delay(250, token); // Wait 250ms for file operations to settle
								Console.WriteLine($"[LiveReload] Static file changed: {e.Name}");
								await broadcastReloadAsync();
							}
							catch(TaskCanceledException)
							{
								// Another change came in before the 250ms elapsed; ignore this one.
							}
						}, token);
					}
				}

				watcher.Changed += OnFileChanged;
				watcher.Created += OnFileChanged;
				watcher.Renamed += OnFileChanged;

				// Ensure the watcher is cleaned up when the app shuts down
				app.Lifetime.ApplicationStopping.Register(watcher.Dispose);
			}

			// WebSocket Endpoint
			app.Map("/ws-reload", async context =>
			{
				if(context.WebSockets.IsWebSocketRequest)
				{
					using var webSocket = await context.WebSockets.AcceptWebSocketAsync();
					var socketId = Guid.NewGuid();
					var client = new HotReloadClient(webSocket);
					_activeSockets.TryAdd(socketId, client);

					if(!_activeValidationErrors.IsEmpty)
					{
						var bytes = Encoding.UTF8.GetBytes(BuildValidationPayload());
						await SendToClientAsync(client, new ArraySegment<byte>(bytes));
					}

					var buffer = new byte[1024];
					try
					{
						while(webSocket.State == WebSocketState.Open)
						{
							await webSocket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
						}
					}
					catch(WebSocketException)
					{
						// Expected when the browser reloads or closes the tab mid-connection
					}
					catch(OperationCanceledException)
					{
						// Expected when the request or server shuts down
					}
					finally
					{
						_activeSockets.TryRemove(socketId, out _);
						client.SendLock.Dispose();
					}
				}
				else
				{
					context.Response.StatusCode = 400;
				}
			});
		}
	}
}