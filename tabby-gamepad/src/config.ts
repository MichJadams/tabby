import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class GamepadConfigProvider extends ConfigProvider {
    defaults = {
        gamepad: {
            /** Empty: use DEEPGRAM_API_KEY from the environment or ~/.bashrc */
            deepgramApiKey: '',
            deepgramModel: 'nova-3',
        },
    }
}
