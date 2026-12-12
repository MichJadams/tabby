/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import TabbyCoreModule, { ConfigProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { GamepadSettingsTabComponent } from './components/gamepadSettingsTab.component'
import { GamepadConfigProvider } from './config'
import { GamepadLayerService } from './gamepadLayer.service'
import { GamepadSettingsTabProvider } from './settings'
import './styles.scss'

@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: GamepadConfigProvider, multi: true },
        { provide: SettingsTabProvider, useClass: GamepadSettingsTabProvider, multi: true },
    ],
    declarations: [
        GamepadSettingsTabComponent,
    ],
})
export default class GamepadModule {
    constructor (gamepad: GamepadLayerService) {
        gamepad.start()
    }
}

export { GamepadLayerService }
