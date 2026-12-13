/**
 * The radial menu's sibling for long lists: the same tiles laid out in a
 * scrolling grid, moved through a step at a time.
 */

export type Direction = 'up' | 'down' | 'left' | 'right'

const CELL_WIDTH = 150
/** Short menus get wider tiles so longer labels fit */
const WIDE_CELL_WIDTH = 210
const WIDE_CELL_MAX_ITEMS = 12
const MIN_COLUMNS = 2
const MAX_COLUMNS = 8

/**
 * Where a step from `current` lands. The first `pinned` items form a section
 * of their own (e.g. "Recent") with the rest starting on a fresh row below, so
 * rows are counted per section. Up/down keep the column, landing on a row's
 * last item when it is shorter; past the top or bottom stays put.
 */
export function gridMove (current: number, direction: Direction, count: number, columns: number, pinned = 0): number {
    if (direction === 'left') {
        return Math.max(0, current - 1)
    }
    if (direction === 'right') {
        return Math.min(count - 1, current + 1)
    }
    const pinnedRows = pinned > 0 ? Math.ceil(pinned / columns) : 0
    const rowOf = (i: number) => i < pinned ? Math.floor(i / columns) : pinnedRows + Math.floor((i - pinned) / columns)
    const columnOf = (i: number) => i < pinned ? i % columns : (i - pinned) % columns
    const target = rowOf(current) + (direction === 'up' ? -1 : 1)
    if (target < 0 || target > rowOf(count - 1)) {
        return current
    }
    const first = target < pinnedRows ? target * columns : pinned + (target - pinnedRows) * columns
    const last = Math.min(target < pinnedRows ? pinned - 1 : count - 1, first + columns - 1)
    return Math.min(first + columnOf(current), last)
}

export interface GridMenuOptions {
    title: string
    items: string[]
    /** Per item: shown faded (still selectable) */
    dimmed?: boolean[]
    accent: string
    accentText: string
    /** Initially highlighted entry (default: the first) */
    highlighted?: number
    /** One wide column of left-aligned monospace rows, for long text like commands */
    list?: boolean
    /** The first N items form a separate section at the top (recent picks) */
    pinned?: number
    pinnedTitle?: string
}

export class GridMenu {
    readonly element: HTMLElement
    highlighted: number|null = 0

    private cells: HTMLElement[] = []
    private columns: number
    private body: HTMLElement
    private count: HTMLElement
    private pinned: number

    constructor (options: GridMenuOptions) {
        this.element = document.createElement('div')
        this.element.className = 'tabby-gamepad-grid'
        this.element.style.setProperty('--gp-accent', options.accent)
        this.element.style.setProperty('--gp-accent-text', options.accentText)

        this.highlighted = options.highlighted ?? 0
        this.pinned = Math.max(0, Math.min(options.pinned ?? 0, options.items.length))
        const available = Math.min(window.innerWidth * 0.92, 1100)
        let cellWidth = options.items.length <= WIDE_CELL_MAX_ITEMS ? WIDE_CELL_WIDTH : CELL_WIDTH
        if (options.list) {
            this.element.classList.add('list')
            cellWidth = Math.floor(available) - 20
            this.columns = 1
        } else {
            const fit = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, Math.floor(available / cellWidth)))
            // No wider than the item count, so short menus don't leave empty columns
            this.columns = Math.max(1, Math.min(fit, options.items.length))
        }

        const header = document.createElement('div')
        header.className = 'grid-header'
        const title = document.createElement('span')
        title.className = 'grid-title'
        title.textContent = options.title
        this.count = document.createElement('span')
        this.count.className = 'grid-count'
        header.append(title, this.count)

        this.body = document.createElement('div')
        this.body.className = 'grid-body'
        this.body.style.gridTemplateColumns = `repeat(${this.columns}, ${cellWidth - 8}px)`
        const section = (text: string) => {
            const el = document.createElement('div')
            el.className = 'grid-section'
            el.textContent = text
            this.body.appendChild(el)
        }
        options.items.forEach((label, i) => {
            if (this.pinned && i === 0) {
                section(options.pinnedTitle ?? 'Recent')
            } else if (this.pinned && i === this.pinned) {
                section('All')
            }
            const cell = document.createElement('div')
            cell.className = (options.dimmed?.[i] ? 'cell dimmed' : 'cell') + (i < this.pinned ? ' pinned' : '')
            cell.textContent = label
            cell.title = label
            this.body.appendChild(cell)
            this.cells.push(cell)
        })

        this.element.append(header, this.body)
        document.body.appendChild(this.element)
        this.render()
    }

    move (direction: Direction): void {
        this.select(gridMove(this.highlighted ?? 0, direction, this.cells.length, this.columns, this.pinned))
    }


    destroy (): void {
        this.element.remove()
    }

    private select (index: number): void {
        this.highlighted = Math.max(0, Math.min(this.cells.length - 1, index))
        this.render()
    }

    private render (): void {
        this.cells.forEach((cell, i) => cell.classList.toggle('highlighted', i === this.highlighted))
        this.count.textContent = this.highlighted === null ? `${this.cells.length}` : `${this.highlighted + 1} / ${this.cells.length}`
        if (this.highlighted !== null) {
            this.cells[this.highlighted].scrollIntoView({ block: 'nearest' })
        }
    }
}
