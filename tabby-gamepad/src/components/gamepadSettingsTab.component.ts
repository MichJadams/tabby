import { Component, HostBinding } from '@angular/core'
import { ConfigService } from 'tabby-core'

import { KeySource, resolveApiKey } from '../dictation'

/** @hidden */
@Component({
    templateUrl: './gamepadSettingsTab.component.pug',
})
export class GamepadSettingsTabComponent {
    @HostBinding('class.content-box') true

    keySource: KeySource|null|undefined = undefined
    showKey = false

    constructor (public config: ConfigService) {
        this.checkKey()
    }

    save (): void {
        this.config.save()
        this.checkKey()
    }

    async checkKey (): Promise<void> {
        this.keySource = (await resolveApiKey(this.config.store.gamepad.deepgramApiKey))?.source ?? null
    }
}
