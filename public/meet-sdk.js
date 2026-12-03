/* NexGen MeetSDK: lightweight external-meeting-API-style iframe wrapper. */
(function (global) {
  'use strict';
  class MeetSDK {
    constructor(domain, options) {
      this.options = options || {};
      const requestedOrigin = !domain ? global.location.origin : (String(domain).includes('://') ? String(domain) : global.location.origin);
      this.origin = new URL(requestedOrigin, global.location.href).origin;
      if (this.origin !== global.location.origin) throw new Error('MeetSDK must be hosted on the NexGen origin.');
      this.listeners = Object.create(null);
      this.iframe = document.createElement('iframe');
      this.iframe.title = 'NexGen video meeting';
      this.iframe.allow = 'camera; microphone; display-capture; autoplay; fullscreen';
      this.iframe.allowFullscreen = true;
      this.iframe.referrerPolicy = 'same-origin';
      const dimension = value => typeof value === 'number' ? value + 'px' : (value || '100%');
      this.iframe.style.cssText = 'border:0;width:' + dimension(this.options.width) + ';height:' + dimension(this.options.height) + ';border-radius:16px;';
      const room = encodeURIComponent(this.options.roomName || '');
      this.iframe.src = new URL('/meet/' + room + '?embed=1', this.origin).toString();
      (this.options.parentNode || document.body).appendChild(this.iframe);
      this._onMessage = this._onMessage.bind(this);
      global.addEventListener('message', this._onMessage);
      this.iframe.addEventListener('load', () => {
        this.iframe.contentWindow.postMessage({
          type: 'meet-sdk:init', token: this.options.token || '', livekitUrl: this.options.livekitUrl || '',
          userInfo: this.options.userInfo || {}, config: this.options.config || {}
        }, this.origin);
      });
    }
    on(event, callback) { (this.listeners[event] ||= []).push(callback); return this; }
    _emit(event, payload) { (this.listeners[event] || []).forEach(fn => { try { fn(payload || {}); } catch (e) { console.error(e); } }); }
    _onMessage(event) {
      if (event.origin !== this.origin || event.source !== this.iframe.contentWindow) return;
      const data = event.data || {};
      if (data.type !== 'meet-sdk:event') return;
      const map = { participantJoined: 'participantJoined', participantLeft: 'participantLeft', recordingStarted: 'recordingStarted', recordingReady: 'recordingReady', meetingEnded: 'meetingEnded' };
      if (data.event === 'joined') this._emit('participantJoined', data.payload);
      else if (map[data.event]) this._emit(map[data.event], data.payload);
    }
    _command(action) { if (this.iframe.contentWindow) this.iframe.contentWindow.postMessage({ type: 'meet-sdk:command', action }, this.origin); }
    toggleAudio() { this._command('toggleAudio'); }
    toggleVideo() { this._command('toggleVideo'); }
    hangup() { this._command('hangup'); }
    dispose() { global.removeEventListener('message', this._onMessage); this.iframe.remove(); this.listeners = Object.create(null); }
  }
  global.MeetSDK = MeetSDK;
})(window);
