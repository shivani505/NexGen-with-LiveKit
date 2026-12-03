import { Room, RoomEvent, Track } from 'https://cdn.jsdelivr.net/npm/livekit-client@2.15.6/dist/livekit-client.esm.mjs';

const app = document.getElementById('meetApp');
if (!app) throw new Error('NexGen meeting container is missing.');
const $ = (id) => document.getElementById(id);
const roomName = app.dataset.room;
const tracking = app.dataset.track === 'true';
const sessionId = app.dataset.session;
const returnUrl = app.dataset.return || '/sessions';
let isHost = app.dataset.host === 'true';
let room = null, previewStream = null, joined = false, leaving = false;
let micEnabled = true, camEnabled = true, recordingId = null, recorder = null;
let recordStartedAt = 0, uploadQueue = Promise.resolve(), canvasTimer = null;
let audioContext = null, audioDestination = null, audioSources = new Set(), heartbeatTimer = null, lobbyTimer = null;
let activeSpeakers = new Set(), panelOpen = false, embedded = app.dataset.embed === 'true', sdkAuth = null, autoRecordEnabled = true;

function toast(message) { const el = $('meetToast'); if (!el) return; el.textContent = message; el.classList.add('show'); clearTimeout(el._timer); el._timer = setTimeout(() => el.classList.remove('show'), 3200); }
function status(message) { if ($('meetStatus')) $('meetStatus').textContent = message; }
async function api(url, body, method = 'POST') {
  const options = { method, credentials: 'same-origin', headers: {} };
  if (body instanceof FormData) options.body = body;
  else if (body !== undefined && body !== null) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok && response.status !== 202) throw new Error(data.error || 'Request failed.');
  return { ...data, _status: response.status };
}
function avatar(name) { const parts = String(name || 'Guest').trim().split(/\s+/); return ((parts[0] || 'G')[0] + (parts.length > 1 ? parts.at(-1)[0] : '')).toUpperCase(); }
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }
function setPreviewState() { if ($('previewPlaceholder')) $('previewPlaceholder').style.display = previewStream && camEnabled ? 'none' : 'grid'; }
async function preview() {
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera and microphone require HTTPS or localhost.');
    previewStream = await navigator.mediaDevices.getUserMedia({ video: camEnabled, audio: micEnabled });
    $('previewVideo').srcObject = previewStream; setPreviewState();
  } catch (error) { setPreviewState(); toast(error.message || 'Camera preview is unavailable.'); }
}
function stopPreview() { previewStream?.getTracks().forEach(track => track.stop()); previewStream = null; }
function syncButtons() {
  const mic = $('micBtn'), cam = $('camBtn');
  if (mic) { mic.classList.toggle('muted', !micEnabled); mic.querySelector('i').className = micEnabled ? 'fa-solid fa-microphone' : 'fa-solid fa-microphone-slash'; }
  if (cam) { cam.classList.toggle('muted', !camEnabled); cam.querySelector('i').className = camEnabled ? 'fa-solid fa-video' : 'fa-solid fa-video-slash'; }
  $('preMic')?.classList.toggle('active', micEnabled); $('preCam')?.classList.toggle('active', camEnabled);
}
$('preMic')?.addEventListener('click', () => { micEnabled = !micEnabled; previewStream?.getAudioTracks().forEach(t => t.enabled = micEnabled); syncButtons(); });
$('preCam')?.addEventListener('click', () => { camEnabled = !camEnabled; previewStream?.getVideoTracks().forEach(t => t.enabled = camEnabled); setPreviewState(); syncButtons(); });

function makeTile(identity, name, track, local = false) {
  let el = document.querySelector(`.meet-tile[data-identity="${CSS.escape(identity)}"]`);
  if (!el) {
    el = document.createElement('article'); el.className = 'meet-tile'; el.dataset.identity = identity;
    el.innerHTML = '<div class="tile-video-wrap"><div class="tile-avatar"></div><video autoplay playsinline></video></div><span class="tile-name"></span><span class="tile-speaking" aria-hidden="true"></span>';
    $('videoGrid').appendChild(el);
  }
  el.querySelector('.tile-avatar').textContent = avatar(name);
  el.querySelector('.tile-name').textContent = name || 'Guest';
  const video = el.querySelector('video'); video.muted = local;
  if (track) { track.attach(video); video.style.display = 'block'; el.querySelector('.tile-avatar').style.display = 'none'; }
  else { video.style.display = 'none'; el.querySelector('.tile-avatar').style.display = 'grid'; }
  return el;
}
function removeTile(identity) { document.querySelector(`.meet-tile[data-identity="${CSS.escape(identity)}"]`)?.remove(); }
function addAudioToRecording(track) {
  if (!audioContext || !audioDestination || !track?.mediaStreamTrack || audioSources.has(track.sid)) return;
  try { const source = audioContext.createMediaStreamSource(new MediaStream([track.mediaStreamTrack])); source.connect(audioDestination); audioSources.add(track.sid || track.mediaStreamTrack.id); } catch (error) { console.warn('Could not mix participant audio', error); }
}
function addParticipant(participant) {
  let videoTrack = null;
  participant.trackPublications?.forEach(publication => { if (publication.kind === Track.Kind.Video && publication.track) videoTrack = publication.track; if (publication.kind === Track.Kind.Audio && publication.track) addAudioToRecording(publication.track); });
  const visibleVideoCount = document.querySelectorAll('.meet-tile video[style*="block"]').length;
  makeTile(participant.identity, participant.name || participant.identity, visibleVideoCount < 16 ? videoTrack : null, false);
}
function renderPeople() {
  const people = [];
  if (room?.localParticipant) people.push(room.localParticipant);
  room?.remoteParticipants?.forEach(person => people.push(person));
  if ($('peopleCount')) $('peopleCount').textContent = `${people.length} participant${people.length === 1 ? '' : 's'}`;
  if (!$('peopleList')) return;
  $('peopleList').innerHTML = people.map(person => `<div class="person-row"><span class="person-avatar">${avatar(person.name || person.identity)}</span><span class="person-name">${escapeHtml(person.name || person.identity)}${person === room.localParticipant ? ' (You)' : ''}</span>${person.isSpeaking ? '<i class="fa-solid fa-volume-high"></i>' : ''}${isHost && person !== room.localParticipant ? `<button class="remove-person" data-remove="${escapeHtml(person.identity)}" title="Remove participant"><i class="fa-solid fa-user-xmark"></i></button>` : ''}</div>`).join('');
}
function onTrackSubscribed(track, publication, participant) {
  if (track.kind === Track.Kind.Video) {
    const visible = document.querySelectorAll('.meet-tile video[style*="block"]').length;
    makeTile(participant.identity, participant.name || participant.identity, visible < 16 ? track : null);
  }
  if (track.kind === Track.Kind.Audio) { const audio = track.attach(); audio.autoplay = true; audio.style.display = 'none'; document.body.appendChild(audio); addAudioToRecording(track); }
}
function publishData(message) { if (room) room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(message)), { reliable: true }); }
function sdkEvent(event, payload = {}) { if (window.parent !== window) window.parent.postMessage({ type: 'meet-sdk:event', event, payload }, window.location.origin); }
function handleDataMessage(message, participant) {
  if (message.type === 'meeting-ended') { finishAndReturn(false, false); return; }
  if (message.type === 'chat') addChat(message.text, participant?.name || 'Guest');
  if (message.type === 'recording') { $('recordingPill').hidden = !message.active; if (message.active) toast('Recording has started'); }
  if (message.type === 'reaction') toast(`${participant?.name || 'Someone'} ${message.emoji || '👍'}`);
  if (message.type === 'hand') toast(`${participant?.name || 'Someone'} raised a hand`);
}
function addChat(text, name) {
  const row = document.createElement('div'); row.className = 'chat-message';
  const strong = document.createElement('strong'); strong.textContent = name || 'Guest';
  const p = document.createElement('p'); p.textContent = String(text || '').slice(0, 1000);
  row.append(strong, p); $('chatMessages')?.appendChild(row); $('chatMessages')?.scrollTo(0, 999999);
}
function openPanel(tab = 'chat') {
  panelOpen = true; $('sidePanel').classList.add('open'); $('meetingMain').classList.add('panel-open');
  document.querySelectorAll('.side-tab').forEach(button => button.classList.toggle('selected', button.dataset.tab === tab));
  $('chatTab').hidden = tab !== 'chat'; $('peopleTab').hidden = tab !== 'people';
  if (tab === 'people') refreshLobby();
}
async function refreshLobby() {
  if (!isHost) return;
  try {
    const data = await api(`/api/meetings/${encodeURIComponent(roomName)}/lobby`, null, 'GET');
    $('lobbyRequests').innerHTML = (data.requests || []).map(request => `<div class="lobby-request"><span>${escapeHtml(request.display_name || 'Guest')} wants to join</span><button data-approve="${request.id}">Approve</button><button data-deny="${request.id}" class="deny">Deny</button></div>`).join('');
  } catch (error) { console.warn('Lobby refresh failed', error); }
}
$('peopleList')?.addEventListener('click', async event => {
  const button = event.target.closest('[data-remove]'); if (!button || !isHost) return;
  try { await api(`/api/meetings/${encodeURIComponent(roomName)}/participants/${encodeURIComponent(button.dataset.remove)}`, null, 'DELETE'); toast('Participant removed'); }
  catch (error) { toast(error.message); }
});
$('lobbyRequests')?.addEventListener('click', async event => {
  const approve = event.target.closest('[data-approve]'), deny = event.target.closest('[data-deny]'); const button = approve || deny; if (!button) return;
  try { await api(`/api/meetings/${encodeURIComponent(roomName)}/lobby/${button.dataset.approve || button.dataset.deny}/approve`, { approved: !!approve }); await refreshLobby(); }
  catch (error) { toast(error.message); }
});
$('chatForm')?.addEventListener('submit', event => { event.preventDefault(); const input = $('chatInput'), text = input.value.trim(); if (!text) return; publishData({ type: 'chat', text }); addChat(text, 'You'); input.value = ''; });
document.querySelectorAll('.side-tab').forEach(button => button.addEventListener('click', () => openPanel(button.dataset.tab)));
$('closePanel')?.addEventListener('click', () => { $('sidePanel').classList.remove('open'); $('meetingMain').classList.remove('panel-open'); panelOpen = false; });
$('chatBtn')?.addEventListener('click', () => openPanel('chat'));
$('micBtn')?.addEventListener('click', async () => { micEnabled = !micEnabled; await room?.localParticipant.setMicrophoneEnabled(micEnabled); syncButtons(); });
$('camBtn')?.addEventListener('click', async () => { camEnabled = !camEnabled; await room?.localParticipant.setCameraEnabled(camEnabled); syncButtons(); });
$('shareBtn')?.addEventListener('click', async () => { try { const enabled = room.localParticipant.isScreenShareEnabled; await room.localParticipant.setScreenShareEnabled(!enabled); toast(enabled ? 'Screen sharing stopped' : 'You are sharing your screen'); } catch { toast('Screen sharing was cancelled'); } });
$('moreBtn')?.addEventListener('click', () => { $('moreMenu').hidden = !$('moreMenu').hidden; });
$('moreMenu')?.addEventListener('click', async event => {
  const action = event.target.closest('button')?.dataset.action; if (!action) return; $('moreMenu').hidden = true;
  if (action === 'hand') { publishData({ type: 'hand' }); toast('Hand raised'); }
  if (action === 'reaction') { publishData({ type: 'reaction', emoji: '👏' }); }
  if (action === 'mute-all' && isHost) { try { await api(`/api/meetings/${encodeURIComponent(roomName)}/mute-all`, {}); toast('All participant microphones muted'); } catch (error) { toast(error.message); } }
  if (action === 'end' && isHost) await finishAndReturn(true, true);
  if (action === 'settings') toast('Use your browser settings to choose your camera and microphone.');
});
$('themeSwitch')?.addEventListener('click', () => app.classList.toggle('light-mode'));
$('leaveBtn')?.addEventListener('click', () => finishAndReturn(isHost, isHost));

async function waitForHostApproval() {
  if (sdkAuth) return;
  await api(`/api/meetings/${encodeURIComponent(roomName)}/lobby`, {});
  if (isHost) return;
  status('Waiting for host approval'); toast('Please wait. The host will let you in shortly.');
  for (let attempt = 0; attempt < 180; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    const result = await api(`/api/meetings/${encodeURIComponent(roomName)}/lobby`, null, 'GET');
    if (result.status === 'approved') return;
    if (result.status === 'denied') throw new Error('The host declined your request to join.');
  }
  throw new Error('The host has not approved your request yet. Please try again.');
}
async function join() {
  if (joined) return;
  const name = $('displayName').value.trim() || 'Guest'; $('joinMeeting').disabled = true; status('Joining…'); stopPreview();
  try {
    await waitForHostApproval();
    const auth = sdkAuth || await api(`/api/meetings/${encodeURIComponent(roomName)}/token`, {});
    if (!auth.server_url || !auth.token) throw new Error('LiveKit is not configured correctly.');
    isHost = !!auth.is_host;
    room = new Room({ adaptiveStream: true, dynacast: true, videoCaptureDefaults: { resolution: { width: 1280, height: 720 } }, publishDefaults: { videoSimulcastLayers: [{ width: 640, height: 360 }, { width: 1280, height: 720 }] } });
    room.on(RoomEvent.TrackSubscribed, onTrackSubscribed);
    room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => { track.detach().forEach(element => element.remove()); if (track.kind === Track.Kind.Video) removeTile(participant.identity); });
    room.on(RoomEvent.ParticipantConnected, participant => { addParticipant(participant); renderPeople(); toast(`${participant.name || participant.identity} joined`); sdkEvent('participantJoined', { identity: participant.identity, name: participant.name }); if (isHost && recordingId) publishData({ type: 'recording', active: true }); });
    room.on(RoomEvent.ParticipantDisconnected, participant => { removeTile(participant.identity); renderPeople(); sdkEvent('participantLeft', { identity: participant.identity, name: participant.name }); });
    room.on(RoomEvent.ActiveSpeakersChanged, speakers => { activeSpeakers = new Set(speakers.map(person => person.identity)); document.querySelectorAll('.meet-tile').forEach(tile => tile.classList.toggle('speaking', activeSpeakers.has(tile.dataset.identity))); });
    room.on(RoomEvent.DataReceived, (payload, participant) => { try { handleDataMessage(JSON.parse(new TextDecoder().decode(payload)), participant); } catch { /* Ignore malformed data messages. */ } });
    room.on(RoomEvent.Disconnected, () => { if (joined && !leaving) finishAndReturn(false, false); });
    await room.connect(auth.server_url, auth.token);
    joined = true;
    if (tracking) await api(`/api/live-session/${sessionId}/join`, {});
    await room.localParticipant.setMicrophoneEnabled(micEnabled);
    await room.localParticipant.setCameraEnabled(camEnabled);
    const localVideo = [...room.localParticipant.videoTrackPublications.values()].find(publication => publication.track)?.track;
    makeTile(room.localParticipant.identity, name, localVideo, true);
    room.remoteParticipants.forEach(addParticipant);
    $('prejoin').hidden = true; $('meetingMain').hidden = false; $('meetToolbar').hidden = false;
    document.querySelectorAll('.host-only').forEach(element => element.hidden = !isHost);
    status('Connected'); renderPeople(); syncButtons();
    if (tracking) { heartbeatTimer = setInterval(() => api(`/api/live-session/${sessionId}/heartbeat`, { active: true }).then(updateAttendance).catch(() => {}), 10000); api(`/api/live-session/${sessionId}/heartbeat`, { active: true }).then(updateAttendance).catch(() => {}); }
    if (isHost) lobbyTimer = setInterval(refreshLobby, 3000);
    sdkEvent('joined', { roomName });
    if (isHost && autoRecordEnabled) await startAutoRecording();
  } catch (error) {
    // A failed join must not be treated as the host intentionally ending the meeting.
    leaving = true; joined = false;
    try { room?.disconnect(); } catch {}
    leaving = false;
    status('Could not join'); toast(error.message || 'Unable to join the meeting.'); $('joinMeeting').disabled = false;
    if (tracking) api(`/api/live-session/${sessionId}/leave`, {}).catch(() => {});
    if (previewStream) previewStream.getTracks().forEach(track => track.stop());
    preview();
  }
}
function updateAttendance(data) { if (data.completed) toast('Attendance requirement completed'); }
$('joinMeeting')?.addEventListener('click', join);

async function startAutoRecording() {
  try {
    const data = await api('/api/recordings/start', { room_name: roomName }); recordingId = data.recording_id; recordStartedAt = Date.now();
    await startCompositeRecorder(); publishData({ type: 'recording', active: true }); $('recordingPill').hidden = false; toast('Automatic recording started'); sdkEvent('recordingStarted', { recordingId });
  } catch (error) { toast('Automatic recording could not start: ' + error.message); }
}
function startCompositeRecorder() {
  const canvas = $('recordCanvas'), context = canvas.getContext('2d');
  const draw = () => {
    context.fillStyle = '#101827'; context.fillRect(0, 0, 1280, 720);
    const tiles = [...document.querySelectorAll('.meet-tile')];
    const videos = tiles.slice(0, 16); const count = Math.max(videos.length, 1), cols = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / cols), cellW = 1280 / cols, cellH = 720 / rows;
    videos.forEach((tile, index) => {
      const x = (index % cols) * cellW, y = Math.floor(index / cols) * cellH, video = tile.querySelector('video');
      context.fillStyle = '#202b3c'; context.fillRect(x + 7, y + 7, cellW - 14, cellH - 14);
      if (video && video.readyState >= 2 && video.videoWidth) { try { context.drawImage(video, x + 7, y + 7, cellW - 14, cellH - 14); } catch { /* Frame not ready. */ } }
      else { context.fillStyle = '#34445c'; context.fillRect(x + 7, y + 7, cellW - 14, cellH - 14); context.fillStyle = '#fff'; context.font = 'bold 42px sans-serif'; context.textAlign = 'center'; context.fillText(tile.querySelector('.tile-avatar')?.textContent || 'G', x + cellW / 2, y + cellH / 2); }
      context.fillStyle = 'rgba(0,0,0,.62)'; context.fillRect(x + 7, y + cellH - 45, cellW - 14, 28); context.fillStyle = '#fff'; context.font = '18px sans-serif'; context.textAlign = 'left'; context.fillText((tile.querySelector('.tile-name')?.textContent || 'Guest').slice(0, 32), x + 18, y + cellH - 25);
    });
    if (tiles.length > 16) { context.fillStyle = '#fff'; context.font = '16px sans-serif'; context.fillText(`+${tiles.length - 16} participants`, 24, 32); }
  };
  draw(); canvasTimer = setInterval(draw, 1000 / 30);
  const stream = canvas.captureStream(30); audioContext = new AudioContext(); audioDestination = audioContext.createMediaStreamDestination();
  room.localParticipant.audioTrackPublications.forEach(publication => { if (publication.track) addAudioToRecording(publication.track); });
  room.remoteParticipants.forEach(participant => participant.audioTrackPublications.forEach(publication => { if (publication.track) addAudioToRecording(publication.track); }));
  audioDestination.stream.getAudioTracks().forEach(track => stream.addTrack(track));
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' : 'video/webm';
  recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2500000 });
  recorder.ondataavailable = event => { if (event.data?.size) uploadQueue = uploadQueue.then(() => uploadChunk(event.data)).catch(error => { console.error('Recording chunk upload failed', error); toast('Recording upload interrupted. Check your connection.'); }); };
  recorder.start(10000);
}
async function uploadChunk(blob) {
  if (!recordingId) return;
  const form = new FormData(); form.append('chunk', blob, 'recording.webm');
  const response = await fetch(`/api/recordings/${recordingId}/chunk`, { method: 'POST', body: form, credentials: 'same-origin' });
  if (!response.ok) throw new Error('Recording chunk upload failed.');
}
async function finishRecording() {
  if (!recordingId) return;
  try {
    if (recorder && recorder.state !== 'inactive') { await new Promise(resolve => { recorder.addEventListener('stop', resolve, { once: true }); recorder.stop(); }); }
    clearInterval(canvasTimer); canvasTimer = null;
    await uploadQueue;
    const result = await api(`/api/recordings/${recordingId}/finish`, { duration_sec: Math.floor((Date.now() - recordStartedAt) / 1000) });
    sdkEvent('recordingReady', { recordingId, url: result.url }); toast('Recording saved successfully');
  } catch (error) { console.warn('Recording finalization failed', error); toast('Recording may be incomplete.'); }
  finally { recordingId = null; audioContext?.close().catch(() => {}); audioContext = null; }
}
async function finishAndReturn(endMeeting, broadcast = false) {
  if (leaving) return; leaving = true; clearInterval(heartbeatTimer); clearInterval(lobbyTimer);
  if (isHost) await finishRecording();
  if (isHost && endMeeting) {
    try { if (broadcast) { publishData({ type: 'meeting-ended' }); await new Promise(resolve => setTimeout(resolve, 180)); } await api(`/api/meetings/${encodeURIComponent(roomName)}/end`, {}); }
    catch (error) { console.warn('Could not mark meeting ended', error); }
  }
  if (tracking) await api(`/api/live-session/${sessionId}/leave`, {}).catch(() => {});
  const localIdentity = room?.localParticipant?.identity; room?.disconnect(); sdkEvent(endMeeting ? 'meetingEnded' : 'participantLeft', { roomName, identity: localIdentity });
  if (!embedded) window.location.replace(returnUrl); else status('You left the meeting');
}
window.addEventListener('beforeunload', () => {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (recordingId) { const body = new Blob([JSON.stringify({ duration_sec: Math.floor((Date.now() - recordStartedAt) / 1000) })], { type: 'application/json' }); navigator.sendBeacon(`/api/recordings/${recordingId}/finish`, body); }
  if (isHost) navigator.sendBeacon(`/api/meetings/${encodeURIComponent(roomName)}/end`, new Blob(['{}'], { type: 'application/json' }));
  if (tracking && joined) navigator.sendBeacon(`/api/live-session/${sessionId}/leave`, new Blob(['{}'], { type: 'application/json' }));
});

window.addEventListener('message', event => {
  if (event.origin !== window.location.origin || event.source !== window.parent) return;
  const data = event.data || {};
  if (data.type === 'meet-sdk:init') {
    if (data.userInfo?.displayName) $('displayName').value = data.userInfo.displayName;
    if (data.token && data.livekitUrl) sdkAuth = { token: data.token, server_url: data.livekitUrl, is_host: !!window.NEXGEN_MEETING?.isHost };
    if (data.config?.startWithAudioMuted) { micEnabled = false; syncButtons(); }
    if (data.config?.startWithVideoMuted) { camEnabled = false; syncButtons(); }
    if (data.config?.autoRecord === false) autoRecordEnabled = false;
    window.parent.postMessage({ type: 'meet-sdk:event', event: 'ready', payload: { roomName } }, window.location.origin);
  }
  if (data.type === 'meet-sdk:command') {
    if (data.action === 'toggleAudio') $('micBtn')?.click();
    if (data.action === 'toggleVideo') $('camBtn')?.click();
    if (data.action === 'hangup') finishAndReturn(isHost, isHost);
  }
});
preview();
