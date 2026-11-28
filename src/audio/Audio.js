// STUB (owned by AUDIO agent): all game audio. One global instance (created once by Game).
//
// Contract:
//   const audio = new AudioSystem(); await audio.init()        (Web Audio; never throws — degrade silently)
//   audio.setListener(camera)                                    3D listener follows camera each frame
//   audio.attachCar(car) / audio.detachCar(car)                  engine/tire/scrape/nitro loops driven by the public Car state
//   audio.update(dt)                                             per frame
//   audio.play(name, {position?, volume?, pitch?})               one-shots: 'ui_move','ui_select','ui_back','countdown','go','checkpoint',
//                                                                  'lap','finish','wrecked','explosion','glass','impact_light','impact_heavy',
//                                                                  'ragdoll_thud','crowd_cheer','crowd_groan','nitro_pickup','horn', 'score'
//   audio.music  -> { start(), stop(), next(), setVolume(v), nowPlaying (string|null), onTrackChange(fn) }
//                   plays random files from env.musicDir (mp3/ogg/wav/m4a/flac), shuffled, crossfaded
//   audio.setVolumes({master, sfx, music, engine})
//   audio.setPaused(bool)       duck/pause game sfx (pause menu)
//   audio.setSlowmo(0..1)       pitch-down/lowpass effect for slow-motion
//   audio.clearScene()          stop all scene sounds (on event unload)
// The audio module subscribes to bus events itself ('car:impact', 'prop:broken', 'car:explode', 'driver:ejected', ...).
export class AudioSystem {
  constructor() {
    this.music = { start() {}, stop() {}, next() {}, setVolume() {}, nowPlaying: null, onTrackChange() {} };
  }
  async init() {}
  setListener(camera) {}
  attachCar(car) {}
  detachCar(car) {}
  update(dt) {}
  play(name, opts) {}
  setVolumes(v) {}
  setPaused(p) {}
  setSlowmo(v) {}
  clearScene() {}
}
