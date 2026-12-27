// A labelled button for each picture. Without this script the row still scrolls. Nothing moves by itself.
for (const slider of document.querySelectorAll('.slider')) {
  const row = slider.querySelector('.slides'), slides = [...row.children], bar = slider.querySelector('.keys');
  const buttons = [...bar.querySelectorAll('button')];
  let at = 0, timer;
  const show = to => {
    at = to;
    buttons.forEach((button, i) => i === at ? button.setAttribute('aria-current', 'step') : button.removeAttribute('aria-current'));
  };
  const go = to => {
    clearTimeout(timer); // An earlier move must not undo this choice.
    show(Math.max(0, Math.min(slides.length - 1, to)));
    row.scrollTo({left: slides[at].offsetLeft - slides[0].offsetLeft, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  };
  bar.addEventListener('click', event => { if (event.target.dataset.to) go(Number(event.target.dataset.to)); });
  row.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    go(at + (event.key === 'ArrowRight' ? 1 : -1));
  });
  // After a swipe, once the row rests.
  row.addEventListener('scroll', () => {
    clearTimeout(timer);
    timer = setTimeout(() => show(Math.round(row.scrollLeft / row.clientWidth)), 200);
  });
  bar.hidden = false;
  show(0);
}
