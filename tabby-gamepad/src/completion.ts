import { HelperProcess, ShellTarget } from './target'

/**
 * Tab completion from a background PowerShell, via TabExpansion2 - the same
 * engine PSReadLine's Tab uses. It runs where the pane's shell runs (see
 * target.ts): on an SSH host it completes that host's files and commands. It loads the user's profile, so native
 * completers registered there (Register-ArgumentCompleter -Native, e.g.
 * from `rustup completions powershell`) apply. Completers registered by
 * hand inside an interactive session are not visible to it.
 *
 * Protocol: one JSON request per stdin line, one marker-prefixed JSON reply
 * per stdout line. The marker skips anything the profile itself prints.
 */

const MARKER = '@@tabby-gamepad@@'
const MAX_MATCHES = 1000
const TIMEOUT_MS = 15000
/** Remote: an SSH login and PowerShell starting up on the host come first */
const REMOTE_TIMEOUT_MS = 30000

const SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
$commonParameters = [System.Management.Automation.Cmdlet]::CommonParameters + [System.Management.Automation.Cmdlet]::OptionalCommonParameters
$typeAliases = @{
    'String' = 'string'; 'Int32' = 'int'; 'UInt32' = 'uint'; 'Int64' = 'long'; 'UInt64' = 'ulong'
    'Boolean' = 'bool'; 'Char' = 'char'; 'Byte' = 'byte'; 'Double' = 'double'; 'Single' = 'float'
    'Decimal' = 'decimal'; 'DateTime' = 'datetime'; 'ScriptBlock' = 'scriptblock'
    'Hashtable' = 'hashtable'; 'PSObject' = 'psobject'
}

# Type names the way Get-Command -Syntax prints them: string[], uint, FlagsExpression[FileAttributes]
function Format-TypeName ([type]$Type) {
    if ($Type.IsArray) { return (Format-TypeName $Type.GetElementType()) + '[]' }
    if ($Type.IsGenericType) {
        if ($Type.GetGenericTypeDefinition() -eq [Nullable[int]].GetGenericTypeDefinition()) {
            return Format-TypeName $Type.GenericTypeArguments[0]
        }
        $base = $Type.Name -replace '\\x60\\d+$', ''
        return $base + '[' + (($Type.GenericTypeArguments | ForEach-Object { Format-TypeName $_ }) -join ', ') + ']'
    }
    if ($typeAliases.ContainsKey($Type.Name)) { return $typeAliases[$Type.Name] }
    return $Type.Name
}

# One parameter in syntax notation: -LiteralPath <string[]>, [[-Filter] <string>], [-Recurse]
function Format-Parameter ($Command, [string]$Name) {
    $parameter = $Command.Parameters[$Name]
    if (-not $parameter) { return $null }
    $sets = @($parameter.ParameterSets.Values)
    $mandatory = $sets.Count -gt 0 -and -not @($sets | Where-Object { -not $_.IsMandatory }).Count
    $positional = @($sets | Where-Object { $_.Position -ge 0 }).Count -gt 0
    if ($parameter.SwitchParameter) {
        $text = '-' + $Name
    } else {
        $flag = if ($positional) { '[-' + $Name + ']' } else { '-' + $Name }
        $text = $flag + ' <' + (Format-TypeName $parameter.ParameterType) + '>'
    }
    if ($mandatory) { return $text }
    return '[' + $text + ']'
}

# Cmdlet/function/script being typed at the end of the line (aliases resolved), or $null
function Get-TypedCommand ([string]$Line) {
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($Line, [ref]$tokens, [ref]$errors)
    $end = $Line.TrimEnd().Length
    $commandAst = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.CommandAst] }, $true) |
        Where-Object { $_.Extent.EndOffset -eq $end }) | Select-Object -Last 1
    if (-not $commandAst -or -not $commandAst.GetCommandName()) { return $null }
    $info = Get-Command -Name $commandAst.GetCommandName() -ErrorAction SilentlyContinue | Select-Object -First 1
    while ($info -and $info.CommandType -eq 'Alias') { $info = $info.ResolvedCommand }
    if (-not $info -or $info.CommandType -notin 'Cmdlet', 'Function', 'Filter', 'ExternalScript') { return $null }
    return @{ Ast = $commandAst; Info = $info }
}

function Get-Completions ([string]$Line) {
    $typed = Get-TypedCommand $Line
    $query = $Line
    $prefix = ''
    $parametersOnly = $false
    if ($typed) {
        $elements = $typed.Ast.CommandElements
        $last = $elements[$elements.Count - 1]
        if ($Line -match '\\s$') {
            # After a space: list parameters, unless the last one is still waiting for its value
            $waiting = $last -is [System.Management.Automation.Language.CommandParameterAst] -and
                $null -eq $last.Argument -and
                $typed.Info.Parameters[$last.ParameterName] -and
                -not $typed.Info.Parameters[$last.ParameterName].SwitchParameter
            if (-not $waiting) { $query = $Line + '-'; $parametersOnly = $true }
        } elseif ($elements.Count -eq 1) {
            # Just the command name, fully typed: offer its parameters after a space
            $query = $Line + ' -'; $prefix = ' '; $parametersOnly = $true
        }
    }

    $c = TabExpansion2 -inputScript $query -cursorColumn $query.Length
    $items = @($c.CompletionMatches | Select-Object -First ${MAX_MATCHES} | ForEach-Object {
        $label = $_.ListItemText
        $group = $null
        if ($_.ResultType -eq 'ParameterName' -and $typed) {
            $name = $_.CompletionText.TrimStart('-')
            $formatted = Format-Parameter $typed.Info $name
            if ($formatted) { $label = $formatted }
            if ($commonParameters -contains $name) { $group = 'common' }
        }
        @{ text = $prefix + $_.CompletionText; label = $label; type = "$($_.ResultType)"; group = $group }
    })
    if ($parametersOnly) {
        # Inserted at the cursor; nothing typed gets replaced
        return @{ index = $Line.Length; length = 0; matches = $items }
    }
    return @{ index = $c.ReplacementIndex; length = $c.ReplacementLength; matches = $items }
}

while ($null -ne ($request = [Console]::In.ReadLine())) {
    $reply = $null
    try {
        $r = $request | ConvertFrom-Json
        if ($r.cwd -and (Test-Path -LiteralPath $r.cwd -PathType Container)) {
            Set-Location -LiteralPath $r.cwd
        }
        if ($r.kind -eq 'aliases') {
            # text = alias, label = what it runs; the profile's aliases are included
            $reply = @{ matches = @(Get-Alias | Sort-Object Name | ForEach-Object {
                @{ text = $_.Name; label = $_.Definition; type = 'Alias' }
            }) }
        } elseif ($r.kind -eq 'functions') {
            # text = name, label = module ('' = session / $PROFILE); skips this helper's own
            $own = 'Format-TypeName', 'Format-Parameter', 'Get-TypedCommand', 'Get-Completions'
            $reply = @{ matches = @(Get-Command -CommandType Function, Filter |
                Where-Object Name -notin $own | Sort-Object Name | ForEach-Object {
                    @{ text = $_.Name; label = "$($_.Source)"; type = "$($_.CommandType)" }
                }) }
        } else {
            $reply = Get-Completions $r.line
        }
        $reply.id = $r.id
    } catch {
        $reply = @{ id = $r.id; error = "$_" }
    }
    [Console]::Out.WriteLine('${MARKER}' + ($reply | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
}
`

class HelperGoneError extends Error { }

export interface CompletionMatch {
    text: string
    label: string
    /** PowerShell CompletionResultType, e.g. ParameterName, ProviderContainer */
    type: string
    /** 'common' for the common parameters (Verbose, ErrorAction, ...) */
    group?: string|null
}

export interface CompletionResult {
    /** Where in the line the replaced text starts */
    index: number
    length: number
    matches: CompletionMatch[]
}

interface Reply extends Partial<CompletionResult> {
    id: number
    error?: string
}

export class PowerShellCompleter {
    private process: HelperProcess|null = null
    private stdout = ''
    private nextId = 1
    private pending = new Map<number, { resolve: (reply: Reply) => void, reject: (err: Error) => void }>()

    /** @param executable PowerShell on the target (the pane's own when local, `pwsh` on hosts) */
    constructor (public readonly target: ShellTarget, public readonly executable: string) { }

    /** Starts the helper ahead of time so the first completion is quick */
    warmUp (): void {
        this.ensureProcess()
    }

    async complete (line: string, cwd: string|null): Promise<CompletionResult> {
        const reply = await this.requestWithRetry({ line, cwd })
        return { index: reply.index ?? line.length, length: reply.length ?? 0, matches: reply.matches ?? [] }
    }

    /** Every alias the shell knows (Get-Alias): text = alias, label = the command it runs */
    async aliases (): Promise<CompletionMatch[]> {
        return (await this.requestWithRetry({ kind: 'aliases' })).matches ?? []
    }

    /** Functions and filters (Get-Command): text = name, label = module, '' when from the session or $PROFILE */
    async functions (): Promise<CompletionMatch[]> {
        return (await this.requestWithRetry({ kind: 'functions' })).matches ?? []
    }

    private async requestWithRetry (payload: object): Promise<Reply> {
        try {
            return await this.request(payload)
        } catch (err) {
            // This PowerShell build occasionally aborts after several requests;
            // a fresh helper (started by request()) answers fine, so retry once.
            if (err instanceof HelperGoneError) {
                return this.request(payload)
            }
            throw err
        }
    }

    private async request (payload: object): Promise<Reply> {
        const process = this.ensureProcess()
        const id = this.nextId++
        const reply = await new Promise<Reply>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                reject(new Error(`PowerShell${this.where()} did not answer in time`))
            }, this.target.host ? REMOTE_TIMEOUT_MS : TIMEOUT_MS)
            this.pending.set(id, {
                resolve: r => {
                    clearTimeout(timer)
                    resolve(r)
                },
                reject: e => {
                    clearTimeout(timer)
                    reject(e)
                },
            })
            process.write(JSON.stringify({ ...payload, id }) + '\n')
        })
        if (reply.error) {
            throw new Error(reply.error)
        }
        return reply
    }

    dispose (): void {
        this.process?.kill()
        this.process = null
    }

    private where (): string {
        return this.target.host ? ` on ${this.target.host}` : ''
    }

    private ensureProcess (): HelperProcess {
        if (this.process) {
            return this.process
        }
        // Encoded (base64 UTF-16) so the script reaches a remote pwsh intact through any login shell
        const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64')
        const child = this.target.spawn([this.executable, '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded])
        child.onData(chunk => this.onData(chunk))
        child.onExit((code, reason) => {
            // 127: the login shell there couldn't find pwsh; retrying won't help
            const error = code === 127
                ? new Error(`${this.executable} isn't installed${this.where() || ' here'}`)
                : new HelperGoneError(`PowerShell helper${this.where()}: ${reason}`)
            if (this.process === child) {
                this.process = null
            }
            // Fail what's waiting; the next request starts a fresh helper
            for (const { reject } of this.pending.values()) {
                reject(error)
            }
            this.pending.clear()
        })
        this.process = child
        return child
    }

    private onData (chunk: string): void {
        this.stdout += chunk
        let newline = this.stdout.indexOf('\n')
        while (newline >= 0) {
            const line = this.stdout.slice(0, newline).trim()
            this.stdout = this.stdout.slice(newline + 1)
            newline = this.stdout.indexOf('\n')

            const marker = line.indexOf(MARKER)
            if (marker < 0) {
                continue
            }
            try {
                const reply = JSON.parse(line.slice(marker + MARKER.length)) as Reply
                this.pending.get(reply.id)?.resolve(reply)
                this.pending.delete(reply.id)
            } catch (err) {
                console.error('[gamepad] bad completion reply', line, err)
            }
        }
    }
}

/**
 * The text typed so far on the prompt line, read from the terminal screen up
 * to the cursor. With the default `PS <path>> ` prompt the location is
 * returned too (PowerShell doesn't change its process cwd, so the prompt is
 * the reliable source).
 */
/** The slice of xterm.js's API this needs */
interface XtermLike {
    buffer: { active: {
        baseY: number
        cursorY: number
        cursorX: number
        getLine: (row: number) => { isWrapped: boolean, translateToString: (trimRight?: boolean, start?: number, end?: number) => string }|undefined
    } }
}

export function readPromptLine (xterm: XtermLike|undefined): { input: string, cwd: string|null }|null {
    const buffer = xterm?.buffer.active
    if (!buffer) {
        return null
    }
    let row = buffer.baseY + buffer.cursorY
    let text = buffer.getLine(row)?.translateToString(true, 0, buffer.cursorX) ?? ''
    // Long input wraps onto several screen rows
    while (row > 0 && buffer.getLine(row)?.isWrapped) {
        row--
        text = (buffer.getLine(row)?.translateToString(false) ?? '') + text
    }
    const prompt = /^PS (.+?)> /.exec(text)
    if (prompt) {
        return { input: text.slice(prompt[0].length), cwd: prompt[1] }
    }
    return { input: text, cwd: null }
}
