# Quick Drum

Minimalist 3×3 iPad drum pad sampler & DAW loop station PWA.

**Live App (Install as PWA on iPad Safari → Share → Add to Home Screen):**
https://zankae.github.io/quick-drum/

## Features
- **3×3 Square Pads**: Multi-touch MPC-style pad matrix with choke groups (`A`/`B`), LED velocity feedback, and drag-and-drop or file-picker sample import. Hold a pad for 2s to edit, or drag during the second half (`1s–2s`) to smoothly move/swap pads across the grid or drag outside the 3×3 grid into the red delete zone to clear a pad.
- **Hold-to-Edit Sound Shaper**: Long-press any pad (2s) to open its editor — interactive waveform trim, smooth continuous amplitude envelope (`ATK`, `HOLD`, `DEC`), `TUNE`, `PAN`, `GAIN`, bipolar LP/HP `FILT` + `RES`, analog `DRIVE`, lo-fi `CRUSH`, room `VERB`, tempo-synced dub `ECHO`, `REV`, `Choke Group`, and customizable `PUBLIC`/`PRIVATE` Sound Library with GitHub Sync.
- **3-Oscillator Drum Synth**: Tap the sine-wave button in the top-left bar to create custom drum samples with 3 identical oscillators (Sine, Triangle, Saw, Square, White Noise; amplitude & pitch attack/decay, pitch depth, base frequency, and tone filter) plus master Drive — download directly as `.wav`, save Private, publish Public, or assign straight to a pad with overwrite confirmation.
- **4-Module Master FX Rack (`FX`)**: Tap `FX` in the top-left bar for live master bus effects (saved inside presets and baked into `.wav` loop exports) in exact signal order — **4-Band EQ** (`HPF`, `LPF`, Low/Low-Mid/High-Mid/High bands), **Compressor** (pure serial bus compressor before Tape with a live scrolling Gain Reduction graph, `THR`, `RAT`, `ATK`, `REL`, `GAIN`), **Tape** (`REEL` Reel-to-Reel & `CASS` Cassette with magnetic saturation, head bump, wow & flutter, oxide age, and analog stereo hiss), and Hi-Fi **Reverb** (full-air stereo IR, `120ms–4.0s` decay, `PRE`, wet `HPF`, and `DAMP`). Four LED dots above `FX` show which stages are active; hold `FX` or tap `BYPASS` on the FX page to toggle global Master FX bypass.
- **DAW × Loop Pedal Looper**: Arm loop recording so it triggers automatically on your first drum hit, close seamlessly in `FREE` (pedal) or `SYNC` (bar-snapped) mode, layer undoable overdubs, toggle metronome & non-destructive 1/16 quantize, and adjust BPM via stepper, vertical scrub, or tap tempo.
- **Presets & Local Storage**: Starts clean on `Init` (empty), with shared public presets (including pads, BPM, and Master FX) & sounds synced from GitHub, custom synthesized or imported audio samples, and local presets persisted offline in IndexedDB.
- **Seamless `.wav` Export**: Offline 16-bit stereo PCM rendering through the active Master FX chain with seamless tail wraparound.
- **Dark & Light Themes**: Starts in obsidian matte dark mode with a warm ceramic light theme toggle.
