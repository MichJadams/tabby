import { Injectable } from '@angular/core'
import { SettingsTabProvider } from 'tabby-settings'

import { GamepadSettingsTabComponent } from './components/gamepadSettingsTab.component'

/** @hidden */
@Injectable()
export class GamepadSettingsTabProvider extends SettingsTabProvider {
    id = 'gamepad'
    icon = 'gamepad'
    title = 'Gamepad'

    getComponentType (): any {
        return GamepadSettingsTabComponent
    }
}
