// One-time microphone grant for the extension origin (side panels can't show the permission prompt).
const statusEl = document.getElementById('status');

async function ask() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    statusEl.textContent = 'Microphone allowed. You can close this tab and use the mic button in the side panel.';
    statusEl.className = 'ok';
    setTimeout(() => window.close(), 2500);
  } catch (e) {
    statusEl.textContent = `Microphone blocked (${e.name}). Click the icon in the address bar to allow it, then try again.`;
    statusEl.className = 'err';
  }
}

document.getElementById('allow').addEventListener('click', ask);
ask();
