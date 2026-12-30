// “Try the demo” opens the app with made-up contacts, limited to what the beta has (see demo.js).
for (const a of document.querySelectorAll('[data-demo]')) {
  a.addEventListener('click', () => {
    try {
      localStorage.setItem('ligature-demo', 'beta');
    } catch {
      /* storage blocked: the sign-in page offers the demo too */
    }
  });
}
