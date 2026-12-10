/**
 * Push-to-talk speech to text with Deepgram's live streaming API.
 *
 * start() opens the microphone and a WebSocket to /v1/listen; audio goes up
 * as WebM/Opus chunks from MediaRecorder (Deepgram detects the container).
 * stop() flushes the last chunk, sends CloseStream and resolves with every
 * final transcript once Deepgram closes the socket.
 */

import { execFile } from 'child_process'

const LISTEN_URL = 'wss://api.deepgram.com/v1/listen'
const CHUNK_MS = 100
/** How long to wait for Deepgram's last results after the button is released */
const FINISH_TIMEOUT_MS = 5000

export type KeySource = 'settings' | 'environment' | '~/.bashrc'

let bashKey: Promise<string>|null = null

function readKeyFromBash (): Promise<string> {
    const marker = '@@tabby-gamepad-key@@'
    return new Promise(resolve => {
        // The marker separates the value from anything .bashrc itself prints
        execFile('bash', ['-ic', `printf '\\n${marker}%s' "$DEEPGRAM_API_KEY"`], { timeout: 5000 }, (_err, stdout) => {
            const at = stdout.lastIndexOf(marker)
            resolve(at >= 0 ? stdout.slice(at + marker.length).trim() : '')
        })
    })
}

/**
 * Settings first, then Tabby's own environment, then an interactive bash
 * (a desktop launch never runs ~/.bashrc, where the export usually lives).
 */
export async function resolveApiKey (configured: string|undefined): Promise<{ key: string, source: KeySource }|null> {
    if (configured?.trim()) {
        return { key: configured.trim(), source: 'settings' }
    }
    if (process.env.DEEPGRAM_API_KEY?.trim()) {
        return { key: process.env.DEEPGRAM_API_KEY.trim(), source: 'environment' }
    }
    bashKey ??= readKeyFromBash()
    const key = await bashKey
    return key ? { key, source: '~/.bashrc' } : null
}

export interface DictationOptions {
    apiKey: string
    model: string
    /** Called with everything heard so far, interim words included */
    onText: (text: string) => void
}

export class Dictation {
    private finals: string[] = []
    private socket: WebSocket
    private recorder: MediaRecorder|null = null
    private stream: MediaStream|null = null
    /** Chunks recorded before the socket finished opening */
    private queue: Blob[] = []
    private closed: Promise<void>
    private failure: string|null = null
    private cancelled = false

    constructor (private options: DictationOptions) {
        const params = new URLSearchParams({
            model: options.model,
            smart_format: 'true',
            interim_results: 'true',
        })
        // Browsers can't set an Authorization header on a WebSocket; Deepgram takes the key as a subprotocol
        this.socket = new WebSocket(`${LISTEN_URL}?${params}`, ['token', options.apiKey])
        this.socket.onopen = () => {
            for (const chunk of this.queue) {
                this.socket.send(chunk)
            }
            this.queue = []
        }
        this.socket.onmessage = event => this.onMessage(event.data)
        this.closed = new Promise(resolve => {
            this.socket.onclose = event => {
                if (!event.wasClean && !this.cancelled) {
                    this.failure ??= `Deepgram connection closed (${event.code}${event.reason ? ': ' + event.reason : ''}) - check the API key`
                }
                resolve()
            }
        })
        this.socket.onerror = () => {
            this.failure ??= 'Could not reach Deepgram - check the API key and network'
        }
    }

    async start (): Promise<void> {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
        if (this.cancelled) {
            this.releaseMicrophone()
            return
        }
        this.recorder = new MediaRecorder(this.stream, { mimeType: 'audio/webm;codecs=opus' })
        this.recorder.ondataavailable = event => {
            if (!event.data.size) {
                return
            }
            if (this.socket.readyState === WebSocket.OPEN) {
                this.socket.send(event.data)
            } else if (this.socket.readyState === WebSocket.CONNECTING) {
                this.queue.push(event.data)
            }
        }
        this.recorder.start(CHUNK_MS)
    }

    /** Ends the recording and resolves with the transcript */
    async stop (): Promise<string> {
        if (this.recorder && this.recorder.state !== 'inactive') {
            // The final dataavailable fires before onstop
            await new Promise<void>(resolve => {
                this.recorder!.onstop = () => resolve()
                this.recorder!.stop()
            })
        }
        this.releaseMicrophone()

        if (this.socket.readyState === WebSocket.CONNECTING) {
            await Promise.race([
                new Promise(resolve => this.socket.addEventListener('open', resolve, { once: true })),
                this.closed,
            ])
        }
        if (this.socket.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({ type: 'CloseStream' }))
        }
        // Deepgram sends its last results, then closes
        await Promise.race([this.closed, new Promise(resolve => setTimeout(resolve, FINISH_TIMEOUT_MS))])
        if (this.socket.readyState !== WebSocket.CLOSED) {
            this.socket.close()
        }
        const text = this.finals.join(' ').trim()
        if (!text && this.failure) {
            throw new Error(this.failure)
        }
        return text
    }

    /** Drops everything, e.g. when the mode changes mid-sentence */
    cancel (): void {
        this.cancelled = true
        if (this.recorder && this.recorder.state !== 'inactive') {
            this.recorder.stop()
        }
        this.releaseMicrophone()
        this.socket.close()
    }

    private releaseMicrophone (): void {
        this.stream?.getTracks().forEach(track => track.stop())
        this.stream = null
    }

    private onMessage (data: any): void {
        let message: any = null
        try {
            message = JSON.parse(data)
        } catch {
            return
        }
        if (message.type !== 'Results') {
            return
        }
        const transcript: string = message.channel?.alternatives?.[0]?.transcript ?? ''
        if (message.is_final) {
            if (transcript) {
                this.finals.push(transcript)
            }
            this.options.onText(this.finals.join(' '))
        } else {
            this.options.onText([...this.finals, transcript].join(' ').trim())
        }
    }
}
