'use strict';

const { execFile } = require('child_process');
const { isDotnetRunOrWatchCommand, getDotnetCommandKind } = require('./urlParser');

/**
 * Lists running `dotnet watch` / `dotnet run` processes on the local machine.
 * Returns { pid, parentPid, kind, commandLine, childCommandLines, childExecutablePaths, listeningPorts, hasActiveChildren }[],
 * or `null` if process enumeration failed or timed out (so callers do not drop active sessions on transient errors).
 * @returns {Promise<Array<{ pid: number, parentPid: number, kind: string, commandLine: string, childCommandLines: string[], childExecutablePaths: string[], listeningPorts: number[], hasActiveChildren: boolean }> | null>}
 */
function findDotnetWatchProcesses()
{
	if(process.platform === 'win32')
	{
		return findWindowsDotnetWatchProcesses();
	}
	return findUnixDotnetWatchProcesses();
}

function findWindowsDotnetWatchProcesses()
{
	return new Promise((resolve) =>
	{
		const psScript = [
			"$ErrorActionPreference = 'SilentlyContinue'",
			"$searcher = [System.Management.ManagementObjectSearcher]::new('SELECT ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine FROM Win32_Process')",
			"$rawProcs = $searcher.Get()",
			"if (-not $rawProcs) { '[]'; exit 0 }",
			"$byParent = @{}",
			"$byId = @{}",
			"$watches = [System.Collections.ArrayList]::new()",
			"foreach ($p in $rawProcs) {",
			"  $pidInt = [int]$p['ProcessId']",
			"  $ppid = [int]$p['ParentProcessId']",
			"  $name = [string]$p['Name']",
			"  $exe = [string]$p['ExecutablePath']",
			"  $cmd = [string]$p['CommandLine']",
			"  $obj = [PSCustomObject]@{ ProcessId = $pidInt; ParentProcessId = $ppid; Name = $name; ExecutablePath = $exe; CommandLine = $cmd }",
			"  $byId[$pidInt] = $obj",
			"  if (-not $byParent.ContainsKey($ppid)) { $byParent[$ppid] = [System.Collections.ArrayList]::new() }",
			"  [void]$byParent[$ppid].Add($obj)",
			"  if (($name -ieq 'dotnet.exe' -or $name -ieq 'dotnet') -and $cmd -match '(?i)\\b(?:watch|run)\\b') {",
			"    [void]$watches.Add($obj)",
			"  }",
			"}",
			"if ($watches.Count -eq 0) { '[]'; exit 0 }",
			"$portsByPid = @{}",
			"foreach ($line in (netstat -ano)) {",
			"  if ($line -match '^\\s*TCP\\s+\\S+:(\\d+)\\s+(?:0\\.0\\.0\\.0:0|\\[::\\]:0|\\*:0)\\s+\\S+\\s+(\\d+)\\s*$') {",
			"    $portNum = [int]$Matches[1]",
			"    $ownerPid = [int]$Matches[2]",
			"    if (-not $portsByPid.ContainsKey($ownerPid)) { $portsByPid[$ownerPid] = [System.Collections.Generic.HashSet[int]]::new() }",
			"    [void]$portsByPid[$ownerPid].Add($portNum)",
			"  }",
			"}",
			"$watchIdSet = [System.Collections.Generic.HashSet[int]]::new()",
			"foreach ($w in $watches) { [void]$watchIdSet.Add([int]$w.ProcessId) }",
			"$topWatches = @($watches | Where-Object { $curr = [int]$_.ParentProcessId; $hasAnc = $false; $guard = 0; while ($curr -gt 0 -and $guard -lt 16) { if ($watchIdSet.Contains($curr)) { $hasAnc = $true; break }; if (-not $byId.ContainsKey($curr)) { break }; $curr = [int]$byId[$curr].ParentProcessId; $guard++ }; -not $hasAnc })",
			"$result = foreach ($w in $topWatches) {",
			"  $queue = [System.Collections.Queue]::new()",
			"  $visited = [System.Collections.Generic.HashSet[int]]::new()",
			"  [void]$visited.Add([int]$w.ProcessId)",
			"  $queue.Enqueue([int]$w.ProcessId)",
			"  $descendants = [System.Collections.ArrayList]::new()",
			"  while ($queue.Count -gt 0) {",
			"    $curr = $queue.Dequeue()",
			"    if ($byParent.ContainsKey($curr)) {",
			"      foreach ($child in $byParent[$curr]) {",
			"        $cid = [int]$child.ProcessId",
			"        if ($visited.Add($cid)) {",
			"          [void]$descendants.Add($child)",
			"          $queue.Enqueue($cid)",
			"        }",
			"      }",
			"    }",
			"  }",
			"  $activeProcs = @($descendants | Where-Object { $_.CommandLine -notmatch '(?i)dotnet-watch\\.dll' -and $_.Name -notmatch '(?i)^(conhost|vbcscompiler|git)\\.exe$' })",
			"  $appProcs = @($activeProcs | Where-Object { $_.Name -notmatch '(?i)^(msbuild|csc)\\.exe$' })",
			"  $childCmds = @($appProcs | ForEach-Object { if ($_.CommandLine) { $_.CommandLine } elseif ($_.ExecutablePath) { $_.ExecutablePath } } | Where-Object { $_ })",
			"  $childExes = @($appProcs | Select-Object -ExpandProperty ExecutablePath | Where-Object { $_ })",
			"  $portSet = [System.Collections.Generic.HashSet[int]]::new()",
			"  foreach ($ap in $appProcs) {",
			"    $apId = [int]$ap.ProcessId",
			"    if ($portsByPid.ContainsKey($apId)) {",
			"      foreach ($pt in $portsByPid[$apId]) { [void]$portSet.Add($pt) }",
			"    }",
			"  }",
			"  $ports = @($portSet)",
			"  [PSCustomObject]@{ pid = $w.ProcessId; parentPid = $w.ParentProcessId; commandLine = $w.CommandLine; childCommandLines = $childCmds; childExecutablePaths = $childExes; listeningPorts = $ports; hasActiveChildren = ($activeProcs.Count -gt 0) }",
			"}",
			"@($result) | ConvertTo-Json -Compress -Depth 3"
		].join('; ');

		execFile(
			'powershell.exe',
			['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
			{ timeout: 15000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
			(err, stdout) =>
			{
				if(err || !stdout)
				{
					resolve(null);
					return;
				}
				try
				{
					const trimmed = stdout.trim();
					if(!trimmed)
					{
						resolve([]);
						return;
					}
					const parsed = JSON.parse(trimmed);
					const arr = Array.isArray(parsed) ? parsed : [parsed];
					const valid = arr
						.filter((item) => item && typeof item.commandLine === 'string' && isDotnetRunOrWatchCommand(item.commandLine))
						.map((item) => ({
							pid: Number(item.pid),
							parentPid: Number(item.parentPid),
							kind: getDotnetCommandKind(item.commandLine) || 'watch',
							commandLine: item.commandLine,
							childCommandLines: toStringArray(item.childCommandLines),
							childExecutablePaths: toStringArray(item.childExecutablePaths),
							listeningPorts: toNumberArray(item.listeningPorts),
							hasActiveChildren: Boolean(item.hasActiveChildren)
						}));
					resolve(valid);
				}
				catch
				{
					resolve(null);
				}
			}
		);
	});
}

function toStringArray(val)
{
	if(Array.isArray(val))
	{
		return val.filter((c) => typeof c === 'string' && c.length > 0);
	}
	if(typeof val === 'string' && val.length > 0)
	{
		return [val];
	}
	return [];
}

function toNumberArray(val)
{
	const raw = Array.isArray(val) ? val : (val !== null && val !== undefined ? [val] : []);
	return raw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

function findUnixDotnetWatchProcesses()
{
	return new Promise((resolve) =>
	{
		execFile(
			'ps',
			['-eo', 'pid=,ppid=,args='],
			{ timeout: 5000, maxBuffer: 1024 * 1024 },
			(err, stdout) =>
			{
				if(err || !stdout)
				{
					resolve(null);
					return;
				}
				const allProcs = [];
				const byParent = new Map();
				const lines = stdout.split(/\r?\n/);
				for(const line of lines)
				{
					const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
					if(!match)
					{
						continue;
					}
					const proc = {
						pid: Number(match[1]),
						parentPid: Number(match[2]),
						commandLine: match[3].trim()
					};
					allProcs.push(proc);
					if(!byParent.has(proc.parentPid))
					{
						byParent.set(proc.parentPid, []);
					}
					byParent.get(proc.parentPid).push(proc);
				}

				const byId = new Map();
				for(const proc of allProcs)
				{
					byId.set(proc.pid, proc);
				}

				const matched = allProcs.filter((proc) => isDotnetRunOrWatchCommand(proc.commandLine));
				const matchedIds = new Set(matched.map((p) => p.pid));
				const topLevel = matched.filter((proc) =>
				{
					let curr = proc.parentPid;
					let guard = 0;
					while(curr > 0 && guard < 16)
					{
						if(matchedIds.has(curr))
						{
							return false;
						}
						const parent = byId.get(curr);
						if(!parent)
						{
							break;
						}
						curr = parent.parentPid;
						guard++;
					}
					return true;
				});

				const results = [];
				for(const proc of topLevel)
				{
					const queue = [proc.pid];
					const visited = new Set([proc.pid]);
					const childCommandLines = [];
					while(queue.length > 0)
					{
						const curr = queue.shift();
						for(const child of (byParent.get(curr) || []))
						{
							if(!visited.has(child.pid))
							{
								visited.add(child.pid);
								queue.push(child.pid);
								if(!/dotnet-watch\.dll/i.test(child.commandLine))
								{
									childCommandLines.push(child.commandLine);
								}
							}
						}
					}
					results.push({
						pid: proc.pid,
						parentPid: proc.parentPid,
						kind: getDotnetCommandKind(proc.commandLine) || 'watch',
						commandLine: proc.commandLine,
						childCommandLines,
						childExecutablePaths: [],
						listeningPorts: [],
						hasActiveChildren: childCommandLines.some((c) => !/vbcscompiler/i.test(c))
					});
				}
				resolve(results);
			}
		);
	});
}

module.exports = {
	findDotnetWatchProcesses
};
