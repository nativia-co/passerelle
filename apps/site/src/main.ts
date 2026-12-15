import '@nativia/passerelle-ui/define';
import type { CheckoutTransaction, PasCheckout } from '@nativia/passerelle-ui';

// Theme: the inline head script applies a saved choice before paint; this only switches it.
for (const b of document.querySelectorAll<HTMLElement>('[data-toggle-theme]')) {
  b.addEventListener('click', () => {
    const root = document.documentElement;
    const dark = (root.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
    root.dataset.theme = dark ? 'light' : 'dark';
    localStorage.setItem('pas-theme', root.dataset.theme);
  });
}

// The top bar turns to glass only once content scrolls under it.
const onScroll = () => document.body.classList.toggle('scrolled', scrollY > 0);
addEventListener('scroll', onScroll, { passive: true });
onScroll();

const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
if (motion) document.documentElement.classList.add('motion');

// Reveals: each block plays once, when it first enters the viewport.
const reveal = (el: Element, threshold = 0.3) => {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('in');
        io.unobserve(e.target);
      }
    },
    { threshold },
  );
  io.observe(el);
};
for (const h of document.querySelectorAll<HTMLElement>('[data-split]')) {
  const words = (h.textContent ?? '').trim().split(/\s+/);
  h.setAttribute('aria-label', words.join(' '));
  h.replaceChildren(
    ...words.flatMap((w, i) => {
      const span = document.createElement('span');
      span.className = 'w';
      span.setAttribute('aria-hidden', 'true');
      span.style.setProperty('--i', String(i));
      span.textContent = w;
      return i ? [document.createTextNode(' '), span] : [span];
    }),
  );
}
for (const el of document.querySelectorAll('[data-hero]')) requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
for (const list of document.querySelectorAll<HTMLElement>('[data-steps], [data-reveal-rows]')) {
  for (const [i, li] of [...list.children].entries()) (li as HTMLElement).style.setProperty('--i', String(i));
  reveal(list, 0.2);
}
for (const el of document.querySelectorAll('.head, [data-reveal-code], [data-closing]')) reveal(el);

// The photo settles into place as it scrolls up; its chips drift at their own pace.
for (const photo of document.querySelectorAll<HTMLElement>('[data-photo]')) {
  const chips = [...photo.querySelectorAll<HTMLElement>('.chip')];
  const speeds = [-0.12, -0.2, -0.06];
  let queued = false;
  const paint = () => {
    queued = false;
    const r = photo.getBoundingClientRect();
    const k = Math.min(1, Math.max(0, 1 - (r.top - innerHeight * 0.2) / (innerHeight * 0.6)));
    photo.style.setProperty('--k', k.toFixed(3));
    if (!motion) return;
    for (const [i, c] of chips.entries()) c.style.setProperty('--y', String(Math.round((r.top - innerHeight / 2) * speeds[i % speeds.length])));
  };
  addEventListener('scroll', () => {
    if (!queued) requestAnimationFrame(paint);
    queued = true;
  }, { passive: true });
  paint();
}

// The gallery checkout is the real component too. The buttons beside it play the customer's
// phone, because on mobile money the confirmation always happens on the phone, never on the page.
for (const checkout of document.querySelectorAll<PasCheckout>('pas-checkout[data-demo]')) {
  if (checkout.closest('[data-zz]')) continue;
  const fresh = (): CheckoutTransaction => ({
    id: 'pay_demo',
    operator: checkout.dataset.operator ?? 'mtn_momo',
    amount: Number(checkout.dataset.amount ?? 15000),
    currency: checkout.dataset.currency ?? 'XAF',
    phone: checkout.dataset.phone ?? '+237670000000',
    reference: checkout.dataset.reference ?? 'CMD-1042',
    status: 'pending',
    expires_at: new Date(Date.now() + 4 * 60_000).toISOString(),
  });
  checkout.transaction = fresh();
  const controls = checkout.parentElement?.querySelector<HTMLElement>('[data-demo-controls]');
  let timer: ReturnType<typeof setTimeout> | undefined;
  for (const b of controls?.querySelectorAll<HTMLElement>('[data-outcome]') ?? []) {
    b.addEventListener('click', () => {
      if (!controls || checkout.transaction?.status !== 'pending') return;
      checkout.transaction = { ...checkout.transaction, status: b.dataset.outcome as CheckoutTransaction['status'] };
      controls.toggleAttribute('data-settled', true);
      clearTimeout(timer);
      timer = setTimeout(() => {
        checkout.transaction = fresh();
        controls.toggleAttribute('data-settled', false);
      }, 4200);
    });
  }
}

// The path: a line that zigzags down through the four places a payment goes, drawn up to
// where the reader is. It follows the scroll and never holds it. The checkout is the real
// component; on mobile money the customer confirms on the phone, so the phone's buttons work
// and choose the ending.
for (const zz of document.querySelectorAll<HTMLElement>('[data-zz]')) {
  const wrap = zz.querySelector<HTMLElement>('.zz-wrap');
  const svgEl = zz.querySelector<SVGSVGElement>('.zz-path');
  const checkout = zz.querySelector<PasCheckout>('pas-checkout[data-demo]');
  if (!wrap || !svgEl || !checkout) continue;
  const track = svgEl.querySelector<SVGPathElement>('.track');
  const drawn = svgEl.querySelector<SVGPathElement>('.drawn');
  const stopsG = svgEl.querySelector<SVGGElement>('.stops');
  const packet = svgEl.querySelector<SVGCircleElement>('.packet');
  const steps = [...zz.querySelectorAll<HTMLElement>('.zz-steps > li')];
  const done = zz.querySelector<HTMLElement>('[data-done]');
  const log = zz.querySelector<HTMLElement>('[data-log]');
  if (!track || !drawn || !stopsG || !packet) continue;
  const base: CheckoutTransaction = {
    id: 'pay_demo',
    operator: checkout.dataset.operator ?? 'mtn_momo',
    amount: Number(checkout.dataset.amount ?? 15000),
    currency: checkout.dataset.currency ?? 'XAF',
    phone: checkout.dataset.phone ?? '+237670000000',
    reference: checkout.dataset.reference ?? 'CMD-1042',
    status: 'pending',
    expires_at: new Date(Date.now() + 4 * 60_000).toISOString(),
  };
  checkout.transaction = base;
  let outcome: 'succeeded' | 'failed' = 'succeeded';
  let reached = -1;
  let lines: string[] = [];
  let pts: [number, number][] = [];
  let total = 0;

  const layout = () => {
    const box = wrap.getBoundingClientRect();
    const mobile = matchMedia('(max-width: 987px)').matches;
    // On a phone the line runs down one edge per step, alternating, and loops across the gap
    // between two steps, like the zigzag on a wide screen.
    const edge = (i: number) => (i % 2 === 0 ? 8 : box.width - 8);
    pts = steps.map((li, i) => {
      const r = li.querySelector('.vis')?.getBoundingClientRect() ?? li.getBoundingClientRect();
      return [mobile ? edge(i) : r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top];
    });
    if (!pts.length) return;
    let d = `M${pts[0][0]},${pts[0][1] - 233} L${pts[0][0]},${pts[0][1]}`;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      if (mobile) {
        // Down the edge to the gap, across it in one curve (always going down), down to the stop.
        const end = steps[i - 1].getBoundingClientRect().bottom - box.top;
        const start = steps[i].getBoundingClientRect().top - box.top;
        const my = (end + start) / 2;
        const half = Math.max(21, (start - end) / 2 + 21);
        d += ` L${x0},${my - half} C${x0},${my} ${x1},${my} ${x1},${my + half} L${x1},${y1}`;
      } else {
        const my = (y0 + y1) / 2;
        d += ` C${x0},${my} ${x1},${my} ${x1},${y1}`;
      }
    }
    track.setAttribute('d', d);
    drawn.setAttribute('d', d);
    total = drawn.getTotalLength();
    drawn.style.strokeDasharray = `${total} ${total}`;
    stopsG.innerHTML = pts.map(([x, y]) => `<circle class="stop" cx="${x}" cy="${y}" r="7"/>`).join('');
    reached = -2;
    update();
  };
  // The length along the path whose point sits at the given height (the path only goes down).
  const lengthAt = (y: number) => {
    let lo = 0;
    let hi = total;
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2;
      if (drawn.getPointAtLength(mid).y < y) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const time = (s: number) => `09:41:${String(s).padStart(2, '0')}`;
  const render = (n: number) => {
    if (n === reached) return;
    reached = n;
    for (const [i, li] of steps.entries()) li.classList.toggle('on', i <= n);
    zz.querySelector('.route pas-status')?.setAttribute('status', n >= 3 ? outcome : 'pending');
    for (const [i, c] of [...stopsG.children].entries()) c.classList.toggle('on', i <= n);
    zz.dataset.phase = n < 2 ? 'idle' : n === 2 ? 'ring' : 'done';
    zz.dataset.outcome = n >= 3 ? outcome : '';
    const status = n >= 3 ? outcome : 'pending';
    if (checkout.transaction?.status !== status) checkout.transaction = { ...base, status };
    if (done) done.textContent = outcome === 'succeeded' ? 'Paiement confirmé' : 'Paiement refusé';
    const paid = outcome === 'succeeded';
    const all = [
      `<time>${time(2)}</time><span>POST /v1/payments <span class="ok">201</span></span><span class="sub">pay_demo · 15000 XAF · pending</span>`,
      `<time>${time(2)}</time><span>→ MTN MoMo</span><span class="sub">request to +237 6••••••00</span>`,
      `<time>${time(9)}</time><span>← MTN MoMo <span class="${paid ? 'ok' : 'ko'}">${paid ? 'SUCCESSFUL' : 'REJECTED'}</span></span>`,
      `<time>${time(9)}</time><span>POST /webhooks <span class="ok">200</span></span><span class="sub"><span class="ev">payment.${outcome}</span> · signed</span>`,
    ];
    const next = n < 0 ? [] : n < 3 ? all.slice(0, Math.min(2, n + 1)) : all;
    if (!log) return;
    // Only new lines are appended, so each animates once; scrolling back trims the log.
    const diverge = lines.findIndex((l, i) => l !== next[i]);
    const keep = diverge === -1 ? Math.min(lines.length, next.length) : diverge;
    while (log.children.length > keep) log.lastElementChild?.remove();
    for (const l of next.slice(keep)) {
      const li = document.createElement('li');
      li.innerHTML = l;
      log.append(li);
    }
    lines = next;
  };
  let queued = false;
  const update = () => {
    queued = false;
    if (!pts.length) return;
    const box = wrap.getBoundingClientRect();
    const y = innerHeight * 0.66 - box.top;
    const len = Math.max(0, Math.min(total, lengthAt(y)));
    drawn.style.strokeDashoffset = String(total - len);
    const pt = drawn.getPointAtLength(len);
    packet.setAttribute('cx', String(pt.x));
    packet.setAttribute('cy', String(pt.y));
    packet.style.opacity = len > 0 && len < total ? '1' : '0';
    let n = -1;
    for (const [i, p] of pts.entries()) if (y >= p[1] - 8) n = i;
    render(n);
  };
  addEventListener('scroll', () => {
    if (!queued) requestAnimationFrame(update);
    queued = true;
  }, { passive: true });
  addEventListener('resize', layout);
  new ResizeObserver(layout).observe(wrap);
  for (const b of zz.querySelectorAll<HTMLElement>('[data-outcome]')) {
    b.addEventListener('click', () => {
      outcome = b.dataset.outcome as 'succeeded' | 'failed';
      const target = pts[3];
      if (!target) return;
      const top = wrap.getBoundingClientRect().top + scrollY + target[1] - innerHeight * 0.66 + 8;
      scrollTo({ top, behavior: motion ? 'smooth' : 'auto' });
    });
  }
  layout();
}

// Copy buttons on code blocks.
for (const b of document.querySelectorAll<HTMLElement>('[data-copy]')) {
  b.addEventListener('click', async () => {
    const target = document.getElementById(b.dataset.copy!);
    if (!target) return;
    await navigator.clipboard.writeText(target.textContent ?? '');
    b.textContent = 'Copied';
    setTimeout(() => (b.textContent = 'Copy'), 1500);
  });
}
