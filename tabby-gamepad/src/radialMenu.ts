/**
 * A floating ring of slices drawn in SVG, pointed at with a stick.
 *
 * Angles are measured clockwise from 12 o'clock, so a stick pushed up points
 * at 0 and pushed right at π/2. Slice i is centred on startAngle + i·width.
 */

const SVG_NS = 'http://www.w3.org/2000/svg'
const SIZE = 460
const CENTER = SIZE / 2
const OUTER_RADIUS = 210
const INNER_RADIUS = 70
const LABEL_RADIUS = (OUTER_RADIUS + INNER_RADIUS) / 2
/** Gap between slices, in radians at the outer edge */
const SLICE_GAP = 0.012
/** The stick has to be pushed this far before it changes the highlight */
const POINT_THRESHOLD = 0.5
/** A new menu ignores the stick until it has come back under this (see `armed`) */
const CENTERED_THRESHOLD = 0.3
const MAX_LINE_LENGTH = 14
const MIN_LINE_LENGTH = 7
/** Rough average glyph width of slice labels, in SVG units */
const CHAR_WIDTH = 7.5

function polar (radius: number, angle: number): [number, number] {
    return [CENTER + radius * Math.sin(angle), CENTER - radius * Math.cos(angle)]
}

function sectorPath (from: number, to: number): string {
    const large = to - from > Math.PI ? 1 : 0
    const [ox0, oy0] = polar(OUTER_RADIUS, from)
    const [ox1, oy1] = polar(OUTER_RADIUS, to)
    const [ix1, iy1] = polar(INNER_RADIUS, to)
    const [ix0, iy0] = polar(INNER_RADIUS, from)
    return [
        `M ${ox0} ${oy0}`,
        `A ${OUTER_RADIUS} ${OUTER_RADIUS} 0 ${large} 1 ${ox1} ${oy1}`,
        `L ${ix1} ${iy1}`,
        `A ${INNER_RADIUS} ${INNER_RADIUS} 0 ${large} 0 ${ix0} ${iy0}`,
        'Z',
    ].join(' ')
}

/** Centred, word-wrapped SVG text */
function textBlock (label: string, x: number, y: number, className: string, maxLineLength = MAX_LINE_LENGTH): SVGTextElement {
    // Pieces keep their separator: words end in ' ', path segments in '/', compound names in '-'
    const pieces = label.match(/[^ /-]*[/-]|[^ /-]+ ?/g) ?? [label]
    const lines: string[] = []
    for (const piece of pieces) {
        const last = lines.length - 1
        if (last >= 0 && (lines[last] + piece).trimEnd().length <= maxLineLength) {
            lines[last] += piece
        } else {
            lines.push(piece)
        }
    }
    lines.forEach((line, i) => {
        lines[i] = line.trimEnd()
    })
    const text = document.createElementNS(SVG_NS, 'text')
    text.setAttribute('class', className)
    text.setAttribute('x', `${x}`)
    text.setAttribute('y', `${y}`)
    text.setAttribute('text-anchor', 'middle')
    text.setAttribute('dominant-baseline', 'middle')
    lines.forEach((line, i) => {
        const span = document.createElementNS(SVG_NS, 'tspan')
        span.setAttribute('x', `${x}`)
        // Spread the lines around the anchor point
        span.setAttribute('dy', i === 0 ? `${-(lines.length - 1) * 0.6}em` : '1.2em')
        span.textContent = line
        text.appendChild(span)
    })
    return text
}

export interface RadialMenuOptions {
    title: string
    items: string[]
    /** CSS colour for the highlighted slice */
    accent: string
    /** Text colour on top of the accent */
    accentText: string
    /** Where slice 0 is centred, radians clockwise from 12 o'clock */
    startAngle?: number
    /** Initially highlighted slice */
    highlighted?: number|null
    /** Drawn size relative to the default 460px; text keeps its on-screen size */
    scale?: number
    /** Follow the stick straight away, e.g. when pushing the stick is what opened the menu */
    armed?: boolean
}

export class RadialMenu {
    readonly element: HTMLElement
    highlighted: number|null

    private slices: SVGGElement[] = []
    /**
     * False until the stick has been centred once, so a stick still held
     * from choosing the parent item doesn't highlight a slice in this menu
     */
    private armed = false
    private sliceWidth: number
    private startAngle: number

    constructor (private options: RadialMenuOptions) {
        this.sliceWidth = 2 * Math.PI / options.items.length
        this.startAngle = options.startAngle ?? 0
        this.highlighted = options.highlighted ?? null
        this.armed = options.armed ?? false

        this.element = document.createElement('div')
        this.element.className = 'tabby-gamepad-radial'
        this.element.style.setProperty('--gp-accent', options.accent)
        this.element.style.setProperty('--gp-accent-text', options.accentText)
        const scale = options.scale ?? 1
        this.element.style.setProperty('--gp-text-scale', `${1 / scale}`)

        const svg = document.createElementNS(SVG_NS, 'svg')
        svg.setAttribute('viewBox', `0 0 ${SIZE} ${SIZE}`)
        svg.setAttribute('width', `${SIZE * scale}`)
        svg.setAttribute('height', `${SIZE * scale}`)

        // Narrow slices get shorter lines: the arc at the label radius is the room there is
        const lineLength = Math.max(MIN_LINE_LENGTH, Math.min(MAX_LINE_LENGTH, Math.floor(LABEL_RADIUS * this.sliceWidth / CHAR_WIDTH)))
        if (options.items.length >= 12) {
            this.element.classList.add('dense')
        }

        options.items.forEach((label, i) => {
            const center = this.startAngle + i * this.sliceWidth
            const group = document.createElementNS(SVG_NS, 'g')
            group.setAttribute('class', 'slice')

            const path = document.createElementNS(SVG_NS, 'path')
            path.setAttribute('d', sectorPath(center - this.sliceWidth / 2 + SLICE_GAP, center + this.sliceWidth / 2 - SLICE_GAP))
            group.appendChild(path)

            const [x, y] = polar(LABEL_RADIUS, center)
            group.appendChild(textBlock(label, x, y, 'slice-label', lineLength))

            svg.appendChild(group)
            this.slices.push(group)
        })

        const hub = document.createElementNS(SVG_NS, 'circle')
        hub.setAttribute('class', 'hub')
        hub.setAttribute('cx', `${CENTER}`)
        hub.setAttribute('cy', `${CENTER}`)
        hub.setAttribute('r', `${INNER_RADIUS - 6}`)
        svg.appendChild(hub)
        svg.appendChild(textBlock(options.title, CENTER, CENTER, 'hub-label'))

        this.element.appendChild(svg)
        document.body.appendChild(this.element)
        this.render()
    }

    get selectedLabel (): string|null {
        return this.highlighted === null ? null : this.options.items[this.highlighted]
    }

    /** Highlights the slice the stick points at; a centred stick keeps the last highlight */
    point (x: number, y: number): void {
        const magnitude = Math.hypot(x, y)
        if (!this.armed) {
            this.armed = magnitude < CENTERED_THRESHOLD
            return
        }
        if (magnitude < POINT_THRESHOLD) {
            return
        }
        const angle = Math.atan2(x, -y)
        const relative = angle - this.startAngle + this.sliceWidth / 2
        const twoPi = 2 * Math.PI
        const index = Math.floor((relative % twoPi + twoPi) % twoPi / this.sliceWidth) % this.options.items.length
        if (index !== this.highlighted) {
            this.highlighted = index
            this.render()
        }
    }

    destroy (): void {
        this.element.remove()
    }

    private render (): void {
        this.slices.forEach((slice, i) => slice.classList.toggle('highlighted', i === this.highlighted))
    }
}
