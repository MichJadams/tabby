import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class GamepadConfigProvider extends ConfigProvider {
    defaults = {
        gamepad: {
            /** Empty: use DEEPGRAM_API_KEY from the environment or ~/.bashrc */
            deepgramApiKey: '',
            deepgramModel: 'nova-3',
            /** In pass through, hold View to dictate: the words are pasted into the focused pane (bracketed paste) */
            passThroughDictation: true,
            /** In pass through, stream the controller to SSH remotes (remote 127.0.0.1:sshForwardPort) */
            sshForward: true,
            sshForwardPort: 47800,
        },
    }
}
