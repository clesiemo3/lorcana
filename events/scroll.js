// Marks sideways-scrolling boxes that have more to the right, so style.css can
// fade that edge. Inlined into the event and planner pages; call after drawing.
const cue = el => el.classList.toggle('more', el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
const scrollCues = () => document.querySelectorAll('.scroll, .pl-scroll').forEach(cue);
document.addEventListener('scroll', e => { if (e.target.matches?.('.scroll, .pl-scroll')) cue(e.target); }, true);
addEventListener('resize', scrollCues);
