// Preview only: there is no server here, so the app runs only as the demo. Anything else goes to the landing page.
try {
  if (localStorage.getItem('ligature-demo') !== 'beta') location.replace('/welcome/');
} catch {
  location.replace('/welcome/');
}
