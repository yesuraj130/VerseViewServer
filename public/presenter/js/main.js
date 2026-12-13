// ===========================================================================
// Presenter Console — Main Entry & Initialization Orchestrator
// ===========================================================================

document.addEventListener('DOMContentLoaded', () =>
{
  initControls();
  initResizer();
  initTabNavigation();
  if (typeof initEmphasis === 'function')
  {
    initEmphasis();
  }
  if (typeof initRecents === 'function')
  {
    initRecents();
  }
  if (typeof initQueue === 'function')
  {
    initQueue();
  }
  if (typeof window.initWakeLockAutoManage === 'function')
  {
    window.initWakeLockAutoManage();
  }

  // Load Songs and Bible catalogs concurrently in parallel
  Promise.all([
    initSongs(),
    initBible()
  ]).catch((err) =>
  {
    console.error('Parallel presenter initialization error:', err);
  });
});
