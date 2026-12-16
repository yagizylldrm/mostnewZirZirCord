import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { IndexCard } from './IndexCard';
import { phoneStill, playPhone } from './phoneSounds';
import { type AuthForm, METHODS, type Method, methodName } from './useAuthForm';

// Geometry, in SVG viewBox units (420 × 400).
const VB_W = 420;
const VB_H = 400;
const CX = 210;
const CY = 262;
const HOLE_RING = 70;
const HOLE_R = 15;
const STOP = 50; // finger stop angle, degrees clockwise from 3 o'clock
/** Hole 1 sits just above 3 o'clock; the rest follow anticlockwise, 30° apart, ending at 0. */
const holeAngle = (k: number) => -10 - (k - 1) * 30;
/** How far hole k travels before it hits the finger stop. */
const maxTurn = (k: number) => STOP - holeAngle(k);
const HOLE: Record<Method, number> = { guest: 1, login: 2, register: 3 };
/** Distance of each printed name from the centre, clear of the dial's rim and the body edge. */
const NAME_R: Record<Method, number> = { guest: 106, login: 111, register: 116 };
const LETTER: Record<Method, string> = { guest: 'G', login: 'L', register: 'R' };

const rad = (deg: number) => (deg * Math.PI) / 180;
const pt = (deg: number, r: number): [number, number] => [CX + r * Math.cos(rad(deg)), CY + r * Math.sin(rad(deg))];

/** Coiled cord from the handset's left end, curling down past the body and tucking in behind it. */
function cordPath() {
  const p0 = [58, 112];
  const c1 = [-6, 170];
  const c2 = [4, 318];
  const p3 = [96, 336];
  const bez = (t: number, i: number) =>
    (1 - t) ** 3 * p0[i] + 3 * (1 - t) ** 2 * t * c1[i] + 3 * (1 - t) * t ** 2 * c2[i] + t ** 3 * p3[i];
  const steps = 220;
  const loops = 30;
  let d = '';
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = bez(t, 0);
    const y = bez(t, 1);
    const dx = bez(Math.min(1, t + 0.002), 0) - bez(Math.max(0, t - 0.002), 0);
    const dy = bez(Math.min(1, t + 0.002), 1) - bez(Math.max(0, t - 0.002), 1);
    const len = Math.hypot(dx, dy) || 1;
    const off = Math.sin(t * loops * Math.PI * 2) * 5;
    d += `${s ? 'L' : 'M'}${(x - (dy / len) * off).toFixed(1)} ${(y + (dx / len) * off).toFixed(1)}`;
  }
  return d;
}

const HANDSET =
  'M48 104C44 84 60 72 96 72L140 72C160 72 170 64 210 62C250 64 260 72 280 72L324 72C360 72 376 84 372 104C370 116 350 120 330 120L290 120C276 120 268 100 250 98L170 98C152 100 144 120 130 120L90 120C70 120 50 116 48 104Z';
const BODY = 'M40 358Q40 382 64 382L356 382Q380 382 380 358L342 142Q336 112 306 112L114 112Q84 112 78 142Z';

const ring = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
/** Finger wheel: a disc with ten finger holes and the centre cut out. */
const PLATE = [
  ring(CX, CY, 98),
  ...Array.from({ length: 10 }, (_, i) => ring(...pt(holeAngle(i + 1), HOLE_RING), HOLE_R)),
  ring(CX, CY, 36),
].join('');

type Drag = { m: Method; last: number; turn: number; moved: number; reached: boolean; ticked: number };

/** Desktop sign-in: dial a method on the rotary phone, lift the handset, fill in the card. */
export function RotaryDesk({ form }: { form: AuthForm }) {
  const [open, setOpen] = useState(false);
  const wheelRef = useRef<SVGGElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  /** When a pointer last pressed or released on the dial: a click right after belongs to that gesture, not to assistive technology. */
  const lastPointer = useRef(0);
  const spinning = useRef(false);
  const timers = useRef<number[]>([]);
  const holeRefs = useRef<Partial<Record<Method, SVGCircleElement | null>>>({});
  const firstField = useRef<HTMLInputElement>(null);
  const pickUpBtn = useRef<HTMLButtonElement>(null);
  const cord = useMemo(cordPath, []);
  const m = form.method;

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));

  /** Turns the finger wheel. Written straight to the DOM: no React render per pointer move. */
  function setWheel(turn: number, transition = 'none') {
    const el = wheelRef.current;
    if (!el) return;
    el.style.transition = transition;
    el.style.transform = `rotate(${turn}deg)`;
  }

  function springBack(from: number) {
    const secs = 0.3 + (from / 360) * 1.3;
    // the ratchet ticks once per notch as the wheel runs home, in time with it
    const notches = Math.round(from / 30);
    for (let i = 0; i < notches; i++) later(() => playPhone('tick', 0.45), ((i + 0.5) / notches) * secs * 900);
    setWheel(0, `transform ${secs}s cubic-bezier(.25,.7,.3,1)`);
    return secs * 1000;
  }

  /** Plays a full dial of method `next`: round to the stop, select, spring back. */
  function dial(next: Method) {
    if (spinning.current || drag.current) return;
    if (phoneStill()) return form.setMethod(next);
    spinning.current = true;
    const to = maxTurn(HOLE[next]);
    setWheel(to, `transform ${0.18 + to / 700}s cubic-bezier(.4,0,.7,.2)`);
    later(
      () => {
        form.setMethod(next);
        later(() => (spinning.current = false), springBack(to));
      },
      (0.18 + to / 700) * 1000 + 20,
    );
  }

  function angleOf(e: PointerEvent) {
    const r = svgRef.current!.getBoundingClientRect();
    const x = ((e.clientX - r.left) * VB_W) / r.width;
    const y = ((e.clientY - r.top) * VB_H) / r.height;
    return (Math.atan2(y - CY, x - CX) * 180) / Math.PI;
  }

  function onHoleDown(e: PointerEvent<SVGCircleElement>, hole: Method) {
    lastPointer.current = performance.now();
    if (spinning.current || e.button !== 0) return;
    e.preventDefault();
    holeRefs.current[hole]?.focus({ preventScroll: true });
    svgRef.current?.setPointerCapture(e.pointerId);
    drag.current = { m: hole, last: angleOf(e), turn: 0, moved: 0, reached: false, ticked: 0 };
    setWheel(0);
  }

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d) return;
    const a = angleOf(e);
    let delta = a - d.last;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    d.last = a;
    d.moved += Math.abs(delta);
    const max = maxTurn(HOLE[d.m]);
    d.turn = Math.max(0, Math.min(max, d.turn + delta));
    // a ratchet tick every 30° the finger pulls the dial round
    const notch = Math.floor(d.turn / 30);
    if (notch > d.ticked) playPhone('tick', 0.5);
    d.ticked = notch;
    setWheel(d.turn);
    if (!d.reached && d.turn >= max - 2) {
      d.reached = true;
      form.setMethod(d.m);
    }
  }

  function onUp() {
    lastPointer.current = performance.now();
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.moved < 4) {
      setWheel(0);
      dial(d.m);
    } else {
      spinning.current = true;
      later(() => (spinning.current = false), springBack(d.turn));
    }
  }

  function onHoleKey(e: KeyboardEvent<SVGCircleElement>, hole: Method) {
    const i = METHODS.indexOf(hole);
    let next: Method | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = METHODS[(i + 1) % 3];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = METHODS[(i + 2) % 3];
    else if (e.key === 'Enter' || e.key === ' ') next = hole;
    if (!next) return;
    e.preventDefault();
    holeRefs.current[next]?.focus();
    dial(next);
  }

  /**
   * A click that no pointer gesture on the dial produced: a screen reader's "activate", or a script's click().
   * Pointer users dial through the drag handlers above, so their clicks are skipped.
   */
  function onHoleClick(hole: Method) {
    if (performance.now() - lastPointer.current < 800) return;
    holeRefs.current[hole]?.focus({ preventScroll: true });
    dial(hole);
  }

  function pickUp() {
    playPhone('pickup');
    setOpen(true);
    later(() => firstField.current?.focus({ preventScroll: true }), phoneStill() ? 0 : 420);
  }

  function hangUp() {
    playPhone('hangup');
    setOpen(false);
    form.setError('');
    pickUpBtn.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && hangUp();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const lifted = { transform: open ? 'translate(-34px,-84px) rotate(-13deg)' : 'none' };

  return (
    <div className={`rotary-stage${open ? ' is-open' : ''}${form.connected ? ' is-ringing' : ''}`}>
      <div className="rotary-phone-col">
        <div className="rotary-phone">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${VB_W} ${VB_H}`}
            role="group"
            aria-label="Rotary phone"
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <defs>
              <linearGradient id="rp-body" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#ffa463" />
                <stop offset=".35" stopColor="#ff7a2f" />
                <stop offset="1" stopColor="#d9581a" />
              </linearGradient>
              <radialGradient id="rp-plate" cx=".38" cy=".3" r=".9">
                <stop offset="0" stopColor="#ffb07a" />
                <stop offset=".55" stopColor="#ff7a2f" />
                <stop offset="1" stopColor="#e0601f" />
              </radialGradient>
              <linearGradient id="rp-chrome" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#f6f7f9" />
                <stop offset=".5" stopColor="#c9ccd1" />
                <stop offset="1" stopColor="#8d939b" />
              </linearGradient>
              <linearGradient id="rp-handset" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#ff9a55" />
                <stop offset=".6" stopColor="#ff7a2f" />
                <stop offset="1" stopColor="#c9500f" />
              </linearGradient>
              <filter id="rp-soft" x="-20%" y="-50%" width="140%" height="200%">
                <feGaussianBlur stdDeviation="9" />
              </filter>
            </defs>

            {/* shadow on the desk */}
            <ellipse cx={CX} cy={386} rx={196} ry={13} fill="#000" opacity=".55" filter="url(#rp-soft)" aria-hidden />

            {/* cord sits behind the body and follows the handset */}
            <g className="rp-handset" style={lifted} aria-hidden>
              <path d={cord} fill="none" stroke="#b9470d" strokeWidth={4.5} strokeLinejoin="round" />
              <path d={cord} fill="none" stroke="#ff9a55" strokeWidth={1.3} opacity=".7" />
            </g>

            <g aria-hidden>
              <path d={BODY} fill="url(#rp-body)" className="rp-body" onClick={() => (open ? hangUp() : pickUp())} />
              {/* top face catching the lamp */}
              <path d="M84 150Q90 124 118 124L302 124Q330 124 336 150" fill="none" stroke="#ffc093" strokeWidth={3} opacity=".55" />
              {/* cradle humps */}
              <path d="M96 116Q98 98 118 98Q138 98 140 116Z" fill="#e8651f" />
              <path d="M280 116Q282 98 302 98Q322 98 324 116Z" fill="#e8651f" />
            </g>

            {/* method names printed on the body beside their holes */}
            <g aria-hidden className="rp-names">
              {METHODS.map((k) => {
                const [x, y] = pt(holeAngle(HOLE[k]), NAME_R[k]);
                return (
                  <text key={k} x={x + 4} y={y + 4} className={k === m ? 'is-on' : undefined}>
                    {methodName[k]}
                  </text>
                );
              })}
            </g>

            {/* recess, then the fixed number card that shows through the holes */}
            <g aria-hidden>
              <circle cx={CX} cy={CY} r={104} fill="#b8480c" />
              <circle cx={CX} cy={CY} r={97} fill="#f3e6c8" />
              {Array.from({ length: 10 }, (_, i) => {
                const k = i + 1;
                const [x, y] = pt(holeAngle(k), HOLE_RING);
                const method = METHODS.find((mm) => HOLE[mm] === k);
                return (
                  <text key={k} x={x} y={y + 5} className={method ? 'rp-letter' : 'rp-digit'}>
                    {method ? LETTER[method] : k % 10}
                  </text>
                );
              })}
            </g>

            {/* the finger wheel: the part that turns */}
            <g ref={wheelRef} className="rp-wheel">
              <path d={PLATE} fill="url(#rp-plate)" fillRule="evenodd" aria-hidden />
              <circle cx={CX} cy={CY} r={97} fill="none" stroke="#ffc093" strokeWidth={1.5} opacity=".6" aria-hidden />
              {Array.from({ length: 10 }, (_, i) => {
                const [x, y] = pt(holeAngle(i + 1), HOLE_RING);
                return <circle key={i} cx={x} cy={y} r={HOLE_R} fill="none" stroke="#a9430b" strokeWidth={1.5} aria-hidden />;
              })}
              <g role="radiogroup" aria-label="Sign-in method">
                {METHODS.map((k) => {
                  const [x, y] = pt(holeAngle(HOLE[k]), HOLE_RING);
                  return (
                    <circle
                      key={k}
                      ref={(el) => {
                        holeRefs.current[k] = el;
                      }}
                      cx={x}
                      cy={y}
                      r={HOLE_R + 2}
                      className="rp-hole"
                      role="radio"
                      aria-checked={k === m}
                      aria-label={methodName[k]}
                      tabIndex={k === m ? 0 : -1}
                      onPointerDown={(e) => onHoleDown(e, k)}
                      onClick={() => onHoleClick(k)}
                      onKeyDown={(e) => onHoleKey(e, k)}
                    />
                  );
                })}
              </g>
            </g>

            {/* centre card and finger stop stay put */}
            <g aria-hidden>
              <circle cx={CX} cy={CY} r={36} fill="url(#rp-chrome)" />
              <circle cx={CX} cy={CY} r={31} fill="#f3e6c8" />
              <text x={CX} y={CY - 2} className="rp-centre">
                ZirZir
              </text>
              <text x={CX} y={CY + 12} className="rp-centre">
                Cord
              </text>
              {(() => {
                const [x1, y1] = pt(STOP, 86);
                const [x2, y2] = pt(STOP + 6, 112);
                return (
                  <>
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#5d6168" strokeWidth={9} strokeLinecap="round" />
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="url(#rp-chrome)" strokeWidth={6} strokeLinecap="round" />
                  </>
                );
              })()}
            </g>

            <g className="rp-handset" style={lifted} aria-hidden>
              <path d={HANDSET} fill="url(#rp-handset)" stroke="#a9430b" strokeWidth={1.5} />
              <path
                d="M96 78L140 78C160 78 172 70 210 68C248 70 260 78 280 78L324 78"
                fill="none"
                stroke="#ffc093"
                strokeWidth={3}
                strokeLinecap="round"
                opacity=".7"
              />
            </g>
          </svg>
          <button
            ref={pickUpBtn}
            type="button"
            className="rp-pickup"
            aria-expanded={open}
            aria-controls="index-card-slot"
            aria-label={open ? 'Hang up' : 'Pick up to sign in'}
            onClick={() => (open ? hangUp() : pickUp())}
          />
        </div>
        <button
          type="button"
          className="label-tape"
          onClick={() => (open ? hangUp() : pickUp())}
          aria-label={open ? `Hang up (${methodName[m]})` : `Pick up to continue: ${methodName[m]}`}
        >
          {/* The live region stays mounted so a screen reader announces the new method; the inner span restarts the typing animation. */}
          <span aria-live="polite" aria-atomic="true">
            <span key={m}>{methodName[m]}</span>
          </span>
        </button>
        <p className={open ? 'rotary-hint is-hidden' : 'rotary-hint'}>Dial a method, then pick up the handset.</p>
      </div>
      <div id="index-card-slot" className="card-slot" inert={!open}>
        <div className="card-slot__inner">
          <IndexCard form={form} onHangUp={hangUp} firstField={firstField} />
        </div>
      </div>
    </div>
  );
}
