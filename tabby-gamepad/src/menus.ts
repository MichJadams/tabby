/**
 * Radial menu contents for shell mode. A node with `children` opens a
 * submenu; a leaf types its `insert` text (or its label) into the shell.
 * Edit freely - the radial menu sizes its slices to however many items a
 * level has (2-12 read comfortably).
 */
export interface MenuNode {
    label: string
    /** Longer name for the menu header, when the label is abbreviated */
    title?: string
    insert?: string
    /** Computes the text to type at selection time (wins over `insert`) */
    getInsert?: () => string
    /** Exact keystrokes to send, with no trailing space added (wins over the above) */
    getKeystrokes?: () => string
    children?: MenuNode[]
    /** Children read on demand, e.g. a folder listing */
    load?: () => Promise<MenuNode[]>
    /** Show the children as one wide column of left-aligned rows */
    list?: boolean
    /** Highlight the last child first (history: newest at the bottom) */
    startAtEnd?: boolean
    /** Run on selection instead of typing anything */
    action?: () => void
    /** Shown faded (still selectable), e.g. an option that can't work yet */
    dimmed?: boolean
    /** The first N children are a separate "Recent" section (they also appear below) */
    pinned?: number
}

const commands = (...names: string[]): MenuNode[] => names.map(label => ({ label }))

const FILES_AND_DATA: MenuNode = {
    label: 'Files & Data',
    children: [
        {
            label: 'Navigation',
            children: commands(
                'Set-Location',
                'Get-Location',
                'Push-Location',
                'Pop-Location',
                'Get-PSDrive',
                'Get-PSProvider',
            ),
        },
        {
            label: 'Items',
            children: commands(
                'Get-ChildItem',
                'Get-Item',
                'New-Item',
                'Remove-Item',
                'Copy-Item',
                'Move-Item',
                'Rename-Item',
                'Test-Path',
                'Resolve-Path',
                'Split-Path',
                'Join-Path',
            ),
        },
        {
            label: 'Conversion & import/export',
            children: commands(
                'ConvertTo-Json',
                'ConvertFrom-Json',
                'ConvertTo-Csv',
                'ConvertFrom-Csv',
                'Import-Csv',
                'Export-Csv',
                'Get-Content',
                'Set-Content',
                'Out-File',
                'Import-Clixml',
                'Export-Clixml',
            ),
        },
    ],
}

const SHELL_ENVIRONMENT: MenuNode = {
    label: 'Shell Environment & setup',
    children: [
        {
            label: 'Help & discovery',
            children: [
                ...commands('Get-Help', 'Get-Command', 'Get-Member', 'Update-Help'),
                // Windows only (a GUI); faded on Linux, where PowerShell doesn't have it
                { label: 'Show-Command', dimmed: process.platform !== 'win32' },
                ...commands('Get-Alias'),
            ],
        },
        {
            label: 'Variables',
            children: [
                ...commands('Get-Variable', 'Set-Variable', 'New-Variable', 'Remove-Variable', 'Clear-Variable'),
                // The environment drive: typed with no trailing space, so the name
                // (or X for tab completion) follows straight on, e.g. $env:PATH
                { label: '$env:', getKeystrokes: () => '$env:' },
            ],
        },
        {
            label: 'Utilities',
            children: commands('Get-Date', 'Set-Date', 'Get-Random', 'Start-Sleep'),
        },
        {
            label: 'History & transcripts',
            children: commands('Get-History', 'Invoke-History', 'Clear-History', 'Start-Transcript', 'Stop-Transcript', 'Clear-Host'),
        },
        {
            label: 'Modules & packages',
            children: commands('Get-Module', 'Import-Module', 'Remove-Module', 'Install-Module', 'Find-Module', 'Update-Module', 'Install-Package'),
        },
        {
            // Variables PowerShell sets itself ("automatic variables" in its docs)
            label: 'Automatic variables',
            children: commands('$PROFILE', '$HOME', '$PWD', '$PSVersionTable', '$LASTEXITCODE'),
        },
    ],
}

/** Not filled in yet: they show as dimmed tiles and say so when picked */
const placeholder = (label: string): MenuNode => ({ label, children: [] })

/** Shell mode, D-pad right */
export const SHELL_MENU: MenuNode = {
    label: 'Commands',
    children: [
        FILES_AND_DATA,
        SHELL_ENVIRONMENT,
        placeholder('System Administration'),
        placeholder('Pipeline, output & Automation'),
    ],
}
