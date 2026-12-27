import './ui/styles.css';
import { registerSW } from 'virtual:pwa-register';

function updateBootProgress(percent: number, label: string): void {
  const bar = document.getElementById('boot-bar');
  const text = document.getElementById('boot-label');
  if (bar) bar.style.width = `${Math.max(5, Math.min(100, percent))}%`;
  if (text) text.textContent = `${label} ${Math.round(percent)}%`;
}

function hideBootLoader(): void {
  const loader = document.getElementById('boot-loader');
  if (!loader) return;
  loader.classList.add('done');
  window.setTimeout(() => loader.remove(), 320);
}

async function boot(): Promise<void> {
  if ('serviceWorker' in navigator) {
    if (import.meta.env.PROD) {
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        reloading = true;
        window.location.reload();
      });
      const updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          void updateSW(true);
        },
        onRegisteredSW(_url, reg) {
          if (reg) {
            void reg.update();
            window.setInterval(() => {
              void reg.update();
            }, 30_000);
          }
        },
      });
    } else {
      void navigator.serviceWorker.getRegistrations().then((regs) => {
        for (const r of regs) void r.unregister();
      });
    }
  }

  updateBootProgress(12, 'Loading 3D engine...');
  const { startGameApp } = await import('./gameApp');
  await startGameApp((pct, msg) => updateBootProgress(pct, msg));
  hideBootLoader();
}

boot().catch((err) => {
  console.error('Failed to start Forest Excavation Sandbox:', err);
  const text = document.getElementById('boot-label');
  if (text) {
    text.textContent = 'Startup error — tap reload or check WebGL2 support.';
  }
});
