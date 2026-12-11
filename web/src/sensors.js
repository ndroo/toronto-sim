// Bike data: live from the Android bridge (Bluetooth sensors / Peloton logs) or manual demo controls.

// Rough Peloton-style output estimate when only cadence + resistance are known.
export const estimatePower = (cad, res) => cad <= 1 ? 0 : cad * (0.25 + (res ?? 35) * 0.035);

export class Sensors {
  constructor() {
    this.bridge = window.BikeBridge || null;
    this.cadence = 0; this.resistance = 35; this.power = 0; this.hr = 0;
    this.live = false; this.source = 'DEMO'; this.status = this.bridge ? 'Searching for bike sensors…' : 'Browser demo · no bike bridge';
    this.hasResistance = true;
    this.demo = { cad: 0, res: 35, auto: /[?&]auto/.test(location.search), sprint: false, t: 0 };
    this._acc = 0;
  }
  update(dt) {
    let d = null;
    if (this.bridge) {
      this._acc += dt;
      if (this._acc > 0.1) { this._acc = 0; try { this._last = JSON.parse(this.bridge.poll()); } catch (e) { this._last = null; } }
      d = this._last;
    }
    if (d && d.status) this.status = d.status;
    if (d && d.peloton) this.peloton = d.peloton;
    if (d && d.fresh) {
      this.live = true; this.source = d.source || 'LIVE';
      const cad = d.cadence >= 0 ? d.cadence : 0;
      this.cadence += (cad - this.cadence) * Math.min(1, dt * 6);
      this.hasResistance = d.resistance >= 0;
      if (this.hasResistance) this.resistance = d.resistance;
      const p = d.power >= 0 ? d.power : estimatePower(this.cadence, this.resistance);
      this.power += (p - this.power) * Math.min(1, dt * 5);
      this.hr = d.hr > 0 ? d.hr : 0;
      return;
    }
    // ---- demo / manual ----
    this.live = false; this.source = 'DEMO'; this.hasResistance = true;
    const dm = this.demo; dm.t += dt;
    if (dm.auto) { dm.cad = 82 + Math.sin(dm.t * 0.21) * 12 + Math.sin(dm.t * 0.9) * 4; dm.res = 38 + Math.sin(dm.t * 0.07) * 14; }
    const target = dm.sprint ? 112 : dm.cad;
    this.cadence += (target - this.cadence) * Math.min(1, dt * 2.5);
    this.resistance += (dm.res - this.resistance) * Math.min(1, dt * 4);
    this.power = estimatePower(this.cadence, this.resistance);
    this.hr = 0;
  }
  speak(text, pitch = 1, rate = 1.05) {
    if (this.bridge && this.bridge.speak) { try { this.bridge.speak(text, pitch, rate); } catch (e) {} return; }
    if ('speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(text); u.pitch = pitch; u.rate = rate; u.volume = 0.9;
      window.speechSynthesis.speak(u);
    }
  }
}
