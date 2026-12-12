/**
 * Terminal mode's Rearrange: Tabby's own Ctrl+Shift rearrange view (pane
 * labels, drop zones), driven from the pad instead of dragged with the mouse.
 * The focused pane is the one being moved; the D-pad walks the drop zones,
 * and A drops it there through the same SplitTabComponent.onTabDropped the
 * mouse uses. The window's outer edges are zones too, which is how a pane
 * ends up spanning the whole height or width.
 */

import { AppService, BaseTabComponent, SplitTabComponent } from 'tabby-core'

import { Direction } from './gridMenu'

const LABEL_ACTIVE = 'active'
const ZONE_HIGHLIGHT = 'highlighted'
const MOVING_LABEL = 'tabby-gamepad-moving'

interface Zone {
    info: any
    element: HTMLElement
}

function centre (rect: DOMRect): { x: number, y: number } {
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

export class Rearrange {
    private zones: Zone[] = []
    private index = 0
    private labels: HTMLElement[] = []

    private constructor (
        private app: AppService,
        public readonly split: SplitTabComponent,
        public readonly moving: BaseTabComponent,
        private host: HTMLElement,
    ) { }

    /** Starts rearranging the focused pane of the active tab, or explains why it can't */
    static async start (app: AppService): Promise<Rearrange|string> {
        const split = app.activeTab
        if (!(split instanceof SplitTabComponent)) {
            return 'Nothing to rearrange here'
        }
        const moving = split.getFocusedTab()
        if (!moving || split.getAllTabs().length < 2) {
            return 'Only one pane · split first, then rearrange'
        }
        const paneElement: HTMLElement|undefined = (moving.hostView as any)?.rootNodes?.[0]
        const host = paneElement?.closest('split-tab') as HTMLElement|null
        if (!host) {
            return 'Could not find the panes on screen'
        }
        if (split.getMaximizedTab()) {
            // Zones are laid out for the real layout, not the zoomed pane; let it settle
            split.maximize(null)
            await new Promise(resolve => setTimeout(resolve, 250))
        }
        const rearrange = new Rearrange(app, split, moving, host)
        rearrange.show()
        return rearrange
    }

    /** Still about the tab on screen, with the same panes */
    get valid (): boolean {
        return this.app.activeTab === this.split && this.split.getAllTabs().includes(this.moving) && this.zones.length > 0
    }

    /** Tabby re-creates the zone elements on every layout (window resize...): find them again */
    private refresh (): void {
        const current = this.zones.at(this.index)
        if (!current || current.element.isConnected) {
            return
        }
        this.show()
    }

    get count (): number {
        return this.zones.length
    }

    private show (): void {
        this.zones.forEach(zone => zone.element.classList.remove(ZONE_HIGHLIGHT))
        // Same as holding Ctrl+Shift: every pane shows its label
        this.labels = Array.from(this.host.querySelectorAll<HTMLElement>(':scope > split-tab-pane-label'))
        this.labels.forEach(x => x.classList.add(LABEL_ACTIVE))
        const movingIndex = this.split.getAllTabs().indexOf(this.moving)
        this.labels[movingIndex]?.classList.add(MOVING_LABEL)
        // Same as starting a drag: the zones it could go to show up
        this.app.emitTabDragStarted(this.moving)

        const elements = Array.from(this.host.querySelectorAll<HTMLElement>(':scope > split-tab-drop-zone'))
        const parent = this.split.getParentOf(this.moving)
        this.zones = this.split._dropZones
            .map((info, i) => ({ info, element: elements.at(i) }))
            .filter((zone): zone is Zone => !!zone.element)
            .filter(({ info }) => info.type === 'relative' && info.relativeTo !== this.moving && !this.isNoOp(info, parent))
        // Reading order, for LB/RB
        this.zones.sort((a, b) => {
            const ra = a.element.getBoundingClientRect()
            const rb = b.element.getBoundingClientRect()
            return Math.round(ra.top - rb.top) || ra.left - rb.left
        })
        // Start next to the pane being moved
        const from = this.paneCentre()
        let best = Infinity
        this.zones.forEach((zone, i) => {
            const c = centre(zone.element.getBoundingClientRect())
            const distance = Math.hypot(c.x - from.x, c.y - from.y)
            if (distance < best) {
                best = distance
                this.index = i
            }
        })
        this.highlight()
    }

    /** Dropping beside the neighbour it already sits next to would change nothing */
    private isNoOp (info: any, parent: any): boolean {
        if (!parent || !info.relativeTo || !parent.children.includes(info.relativeTo)) {
            return false
        }
        const axis = info.side === 'l' || info.side === 'r' ? 'h' : 'v'
        if (parent.orientation !== axis) {
            return false
        }
        const after = info.side === 'r' || info.side === 'b' ? 1 : -1
        return parent.children.indexOf(info.relativeTo) + after === parent.children.indexOf(this.moving)
    }

    private paneCentre (): { x: number, y: number } {
        const element: HTMLElement|undefined = (this.moving.hostView as any)?.rootNodes?.[0]
        return element ? centre(element.getBoundingClientRect()) : { x: 0, y: 0 }
    }

    private highlight (): void {
        this.zones.forEach((zone, i) => zone.element.classList.toggle(ZONE_HIGHLIGHT, i === this.index))
    }

    /** Next zone that way from the highlighted one: nearest, favouring ones straight ahead */
    move (direction: Direction): void {
        this.refresh()
        const from = centre(this.zones[this.index].element.getBoundingClientRect())
        let best = Infinity
        let next = this.index
        this.zones.forEach((zone, i) => {
            if (i === this.index) {
                return
            }
            const c = centre(zone.element.getBoundingClientRect())
            const dx = c.x - from.x
            const dy = c.y - from.y
            const ahead = { left: -dx, right: dx, up: -dy, down: dy }[direction]
            const aside = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx)
            if (ahead <= 1) {
                return
            }
            const score = ahead + aside * 2
            if (score < best) {
                best = score
                next = i
            }
        })
        this.index = next
        this.highlight()
    }

    /** LB / RB: every zone in reading order, wrapping */
    cycle (delta: number): void {
        this.refresh()
        this.index = (this.index + delta + this.zones.length) % this.zones.length
        this.highlight()
    }

    /** Moves the pane to the highlighted zone, as a mouse drop there would */
    drop (): void {
        this.refresh()
        const zone = this.zones[this.index]
        this.end()
        this.split.onTabDropped(this.moving, zone.info)
        this.app.emitTabsChanged()
        this.split.focus(this.moving)
    }

    end (): void {
        this.zones.forEach(zone => zone.element.classList.remove(ZONE_HIGHLIGHT))
        this.labels.forEach(x => x.classList.remove(LABEL_ACTIVE, MOVING_LABEL))
        this.app.emitTabDragEnded()
    }
}
