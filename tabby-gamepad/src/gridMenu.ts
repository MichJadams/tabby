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
}

export class GridMenu {
    readonly element: HTMLElement
    highlighted: number|null = 0

    private cells: HTMLElement[] = []
    private columns: number
    private body: HTMLElement
    private count: HTMLElement

    constructor (options: GridMenuOptions) {
        this.element = document.createElement('div')
        this.element.className = 'tabby-gamepad-grid'
        this.element.style.setProperty('--gp-accent', options.accent)
        this.element.style.setProperty('--gp-accent-text', options.accentText)

        this.highlighted = options.highlighted ?? 0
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
        options.items.forEach((label, i) => {
            const cell = document.createElement('div')
            cell.className = options.dimmed?.[i] ? 'cell dimmed' : 'cell'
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
        const delta = {
            left: -1,
            right: 1,
            up: -this.columns,
            down: this.columns,
        }[direction]
        const current = this.highlighted ?? 0
        const target = current + delta
        // Up/down past the edge stays put rather than jumping to the end
        if ((direction === 'up' || direction === 'down') && (target < 0 || target >= this.cells.length)) {
            if (direction === 'down' && Math.floor(current / this.columns) < Math.floor((this.cells.length - 1) / this.columns)) {
                // Partial last row: land on its last item
                this.select(this.cells.length - 1)
            }
            return
        }
        this.select(target)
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
