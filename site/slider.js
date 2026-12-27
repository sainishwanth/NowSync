// Buttons for a row of pictures. Without this script the row still scrolls.
for (const slider of document.querySelectorAll('.slider')) {
  const row = slider.querySelector('.slides'), slides = [...row.children], bar = slider.querySelector('.keys');
  const [back, next] = bar.querySelectorAll('button'), status = bar.querySelector('[role=status]');
  let at = 0;
  const show = () => {
    back.disabled = at === 0;
    next.disabled = at === slides.length - 1;
    const text = `${at + 1} of ${slides.length}`;
    if (status.textContent !== text) status.textContent = text;
  };
  const go = to => {
    at = Math.max(0, Math.min(slides.length - 1, to));
    row.scrollTo({left: slides[at].offsetLeft - slides[0].offsetLeft, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    show();
  };
  bar.addEventListener('click', event => { if (event.target.dataset.step) go(at + Number(event.target.dataset.step)); });
  row.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    go(at + (event.key === 'ArrowRight' ? 1 : -1));
  });
  // After a swipe, once the row rests.
  let timer;
  row.addEventListener('scroll', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { at = Math.round(row.scrollLeft / row.clientWidth); show(); }, 120);
  });
  bar.hidden = false;
  show();
}
