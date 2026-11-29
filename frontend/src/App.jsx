import { useEffect, useRef, useState } from "react";
import { jsPDF } from "jspdf";

const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || ""
).replace(/\/$/, "");

const SAMPLES = [
  "Velachery main road-la 3 days-aa drainage overflow aaguthu",
  "Anna Nagar 2nd avenue-la garbage 4 naala edukala, romba smell varuthu",
  "Adyar signal pakkathula streetlight work aagala, night-la romba dark-aa irukku",
];



const FEATURES = [
  {
    icon: "mic",
    title: "Speak in any mix",
    text: "Tamil, Tanglish or English. Wispr Flow turns your voice into text and the AI works out what you mean.",
  },
  {
    icon: "route",
    title: "Sent to the right department",
    text: "Streetlights, garbage and roads go to GCC. Sewage and drinking water go to CMWSSB. Power cuts and transformer faults go to TANGEDCO.",
  },
  {
    icon: "doc",
    title: "A petition you can file",
    text: "A formal complaint letter and an RTI Form-A draft, with your name, location, date and time filled in.",
  },
];

function FeatureIcon({ name }) {
  const common = { width: 28, height: 28, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true };
  if (name === "mic")
    return (
      <svg {...common}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
    );
  if (name === "route")
    return (
      <svg {...common}><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="M8.5 6H14a3.5 3.5 0 0 1 0 7h-4a3.5 3.5 0 0 0 0 7h5.5" /></svg>
    );
  return (
    <svg {...common}><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4M10 12h5M10 16h5" /></svg>
  );
}

async function reverseGeocode(lat, lon) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=en`;
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error("Reverse geocoding failed");
  const j = await r.json();
  return j.display_name;
}

function makePdf(title, body, filename) {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const margin = 56;
  const width = doc.internal.pageSize.getWidth() - margin * 2;
  doc.setFont("times", "bold");
  doc.setFontSize(14);
  doc.text(title, margin, 60);
  doc.setFont("times", "normal");
  doc.setFontSize(12);
  const lines = doc.splitTextToSize(body, width);
  let y = 92;
  const pageH = doc.internal.pageSize.getHeight();
  lines.forEach((ln) => {
    if (y > pageH - margin) {
      doc.addPage();
      y = margin;
    }
    doc.text(ln, margin, y);
    y += 17;
  });
  doc.save(filename);
}

export default function App() {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [tab, setTab] = useState("grievance");
  const [address, setAddress] = useState("");
  const [locStatus, setLocStatus] = useState("idle");
  const [copied, setCopied] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [streaming, setStreaming] = useState(0);
  const [listening, setListening] = useState(false);
  const [generatedAt, setGeneratedAt] = useState(null);
  const [pName, setPName] = useState("");
  const [pMobile, setPMobile] = useState("");
  const boxRef = useRef(null);
  const resultRef = useRef(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 220) + "px";
  }, [text]);

  function detectLocation() {
    if (!navigator.geolocation) return setLocStatus("unsupported");
    setLocStatus("loading");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const a = await reverseGeocode(pos.coords.latitude, pos.coords.longitude);
          setAddress(a);
          setLocStatus("ok");
        } catch {
          setAddress(`${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`);
          setLocStatus("ok");
        }
      },
      () => setLocStatus("denied"),
      { timeout: 10000 }
    );
  }

  async function streamDraft(payload, onText) {
    const r = await fetch(`${API_BASE_URL}/api/draft`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!r.ok || !r.body) throw new Error(`Draft failed (${r.status})`);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onText(decoder.decode(value, { stream: true }));
    }
  }

  async function generate() {
    setError("");
    setResult(null);
    setSubmitted(false);
    setGeneratedAt(new Date());
    if (!text.trim()) return setError("Please speak or type your complaint first.");
    setLoading(true);
    try {
      // Phase 1: quick analysis (department, category, ward, Tamil summary)
      const r = await fetch(`${API_BASE_URL}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, address: address || null }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.detail || `Server error ${r.status}`);
      }
      const a = await r.json();
      setResult({ ...a, formal_grievance: "", rti_form_a: "" });
      setTab("grievance");
      setLoading(false);
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);

      // Phase 2: both letters stream in live, at the same time
      const base = {
        text,
        address: address || null,
        department_name: a.department_name,
        issue_category: a.issue_category,
        ward_and_zone: a.ward_and_zone,
      };
      setStreaming(2);
      const run = (kind, field) =>
        streamDraft({ ...base, kind }, (chunk) =>
          setResult((prev) => (prev ? { ...prev, [field]: prev[field] + chunk } : prev))
        )
          .catch((e) => setError(e.message))
          .finally(() => setStreaming((n) => n - 1));
      run("grievance", "formal_grievance");
      run("rti", "rti_form_a");
    } catch (e) {
      setError(e.message);
      setLoading(false);
    }
  }

  const current =
    tab === "grievance" ? result?.formal_grievance : result?.rti_form_a;

  const stamp = generatedAt || new Date();
  const today = stamp.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
  const nowTime = stamp.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
  const dateLine = `${today}, ${nowTime}`;
  function fillPlaceholders(t) {
    if (!t) return "";
    let out = t.replace(/^[ \t]*Date\s*:.*$/gim, `Date: ${dateLine}`);
    out = out.replace(/\[\s*(current\s+)?date[^\]]*\]/gi, dateLine);
    if (pName.trim()) out = out.replace(/\[\s*your name\s*\]/gi, pName.trim());
    if (address.trim()) out = out.replace(/\[\s*your address\s*\]/gi, address.trim());
    if (pMobile.trim()) out = out.replace(/\[\s*your mobile\s*\]/gi, pMobile.trim());
    return out;
  }
  const filled = fillPlaceholders(current);
  const currentTitle =
    tab === "grievance" ? "Municipal Complaint" : "RTI Application - Form A (Sec 6(1))";

  async function copy() {
    await navigator.clipboard.writeText(filled || "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="site">
      <header className="nav-wrap">
        <nav className="nav" aria-label="Main">
          <a className="logo" href="#top" aria-label="MakkalKural home">
            <span className="logo-text">
              <span className="logo-mark">MakkalKural</span>
              <span className="logo-ta">மக்கள் குரல்</span>
            </span>
          </a>
          <div className="nav-links">
            <a href="#how">How it works</a>
          </div>
        </nav>
      </header>

      <main id="top">
        <section className="hero">
          <h1 className="rise r1">
            Speak your complaint.<br />We write the petition.
          </h1>
          <p className="hero-sub rise r2">
            Say it in Tamil, Tanglish or English. We write the petition and address it to the right department.
          </p>
          <div className="hero-cta rise r3">
            <a className="btn dark" href="#try">Start speaking</a>
            <a className="btn soft" href="#how">See how it works</a>
          </div>

          <div className="art rise r4">
            <svg className="art-svg" viewBox="40 84 480 266" role="img" aria-label="A person speaking a complaint into a phone" fill="none" stroke="#101a33" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <line x1="40" y1="332" x2="520" y2="332"/>
            <path d="M112 302 h34 v30 h-34 z" fill="#fff"/>
            <path d="M146 310 q14 0 14 10 t-14 10"/>
            <path d="M122 290 q-6 -8 0 -16 t0 -14 M136 290 q-6 -8 0 -16 t0 -14" strokeWidth="2.4"/>
            <path d="M446 298 h38 l-4 34 h-30 z" fill="#fbe3b0"/>
            <path d="M465 298 C465 268 450 250 438 238 M465 298 C468 270 480 252 492 242 M465 298 C464 276 466 258 466 240"/>
            <ellipse cx="436" cy="236" rx="9" ry="16" transform="rotate(-35 436 236)" fill="#dbe8fb"/>
            <ellipse cx="494" cy="240" rx="9" ry="16" transform="rotate(35 494 240)" fill="#dbe8fb"/>
            <ellipse cx="466" cy="232" rx="9" ry="17" fill="#dbe8fb"/>
            <path d="M287 200 V232 H313 V200 Z" fill="#fff"/>
            <path d="M287 230 C262 234 240 242 230 262 C222 280 220 306 220 332 H380 C380 306 378 280 370 262 C360 242 338 234 313 230 Q300 246 287 230 Z" fill="#dbe8fb"/>
            <path d="M234 264 C224 288 222 310 226 326" strokeWidth="26"/>
            <path d="M234 264 C224 288 222 310 226 326" stroke="#dbe8fb" strokeWidth="19"/>
            <ellipse cx="240" cy="326" rx="15" ry="7" fill="#fff"/>
            <path d="M366 264 C384 282 394 306 391 322" strokeWidth="26"/>
            <path d="M366 264 C384 282 394 306 391 322" stroke="#dbe8fb" strokeWidth="19"/>
            <path d="M391 322 C391 292 381 252 363 220" strokeWidth="22"/>
            <path d="M391 322 C391 292 381 252 363 220" stroke="#dbe8fb" strokeWidth="15"/>
            <rect x="346" y="150" width="26" height="52" rx="7" fill="#fff"/>
            <path d="M353 168 v14 M359 162 v26 M365 170 v10" stroke="#f2a93b" strokeWidth="3"/>
            <circle cx="360" cy="208" r="10" fill="#fff"/>
            <circle cx="300" cy="172" r="40" fill="#fff"/>
            <path d="M260 170 C254 126 292 108 324 122 C344 132 346 158 340 176 C332 152 302 146 278 152 C268 156 262 162 260 170 Z" fill="#101a33"/>
            <circle cx="332" cy="114" r="17" fill="#101a33"/>
            <path d="M283 178 q5 5 10 0 M306 178 q5 5 10 0" strokeWidth="2.6"/>
            <ellipse cx="300" cy="196" rx="6" ry="5" fill="#101a33"/>
            <path d="M232 186 q-16 10 0 24 M214 178 q-26 18 0 42" strokeWidth="2.6"/>
            </svg>
            <div className="float f1">
              <span className="dot-check" aria-hidden="true" />
              <div>
                <b>Petition ready</b>
                <span className="bars" aria-hidden="true"><i /><i /></span>
              </div>
            </div>
            <div className="float f2">
              <small>Routed to</small>
              <div className="f2-row"><b className="pill">GCC</b><span>Street light not working</span></div>
            </div>
          </div>
        </section>

        <section className="built" aria-label="Built with and routes to">
          <div className="built-group">
            <span className="built-label">Built with</span>
            <div className="built-names">
              <span className="wm w1">Wispr Flow</span>
              <span className="wm w2">Google Gemini</span>
              <span className="wm w3">OpenStreetMap</span>
            </div>
          </div>
          <div className="built-group">
            <span className="built-label">Routes to</span>
            <div className="built-names">
              <span className="wm w4">GCC</span>
              <span className="wm w4">CMWSSB</span>
              <span className="wm w4">TANGEDCO</span>
            </div>
          </div>
        </section>

        <section className="features" id="how">
          <h2 className="section-title">From a spoken complaint to a petition you can file</h2>
          <div className="feat-grid">
            {FEATURES.map((f) => (
              <article className="feat" key={f.title}>
                <span className="feat-icon"><FeatureIcon name={f.icon} /></span>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="try" id="try">
          <div className="app-card">
            <div className="block">
              <div className="step">
                <span className="step-no">1</span>
                <h2>Speak your complaint</h2>
              </div>

              <div className="voice">
                <button
                  type="button"
                  className={listening ? "disc active" : "disc"}
                  onClick={() => boxRef.current?.focus()}
                  aria-label="Start voice input"
                >
                  Speak
                </button>
                <div className="voice-title">{listening ? "Ready, speak now" : "Tap Speak to start"}</div>
                <div className="voice-sub">
                  {listening
                    ? "Use your Wispr Flow shortcut and talk in Tamil, Tanglish or English"
                    : "Then use Wispr Flow to say your complaint out loud"}
                </div>
              </div>

              <textarea
                id="c"
                ref={boxRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onFocus={() => setListening(true)}
                onBlur={() => setListening(false)}
                placeholder="Your words will appear here…"
                rows={2}
                aria-label="Your complaint"
              />

              <div className="samples">
                <span className="samples-label">Or try a sample</span>
                {SAMPLES.map((s) => (
                  <button key={s} className="sample" onClick={() => setText(s)}>{s}</button>
                ))}
              </div>
            </div>

            <div className="block">
              <div className="step">
                <span className="step-no">2</span>
                <h2>Add your details</h2>
              </div>
              <div className="fields">
                <input value={pName} onChange={(e) => setPName(e.target.value)} placeholder="Your full name (English)" aria-label="Your full name" />
                <input value={pMobile} onChange={(e) => setPMobile(e.target.value)} placeholder="Mobile number" inputMode="tel" aria-label="Mobile number" />
              </div>
              <div className="loc-row">
                <button className="linkbtn" onClick={detectLocation} disabled={locStatus === "loading"}>
                  {locStatus === "loading" ? "Detecting location…" : locStatus === "ok" ? "Detect again" : "Detect my location"}
                </button>
                {locStatus === "ok" && <span className="loc">Location detected</span>}
                {locStatus === "denied" && <span className="loc">Location blocked. Allow it in the browser address bar.</span>}
                {locStatus === "unsupported" && <span className="loc">This browser cannot share location.</span>}
              </div>
              {locStatus === "ok" && <p className="addr">{address}</p>}
            </div>

            <div className="block">
              <div className="step">
                <span className="step-no">3</span>
                <h2>Create the petition</h2>
              </div>
              <button className="btn dark wide" onClick={generate} disabled={loading}>
                {loading ? "Working on it…" : "Generate complaint and RTI"}
              </button>
              {error && <p className="error" role="alert">{error}</p>}
            </div>

            {result && (
              <div className="block result" ref={resultRef}>
                {result._demo_mode && (
                  <p className="note">Demo mode: no GEMINI_API_KEY on the server, showing a sample result.</p>
                )}
                <div className="dept">
                  <span className="stamp">{result.department}</span>
                  <div>
                    <div className="deptname">{result.department_name}</div>
                    <div className="cat">{result.issue_category}</div>
                  </div>
                </div>
                <dl className="meta">
                  <div><dt>Ward and zone</dt><dd>{result.ward_and_zone}</dd></div>
                  {address && <div><dt>Detected location</dt><dd>{address}</dd></div>}
                </dl>

                <div className="tabs" role="tablist">
                  <button role="tab" aria-selected={tab === "grievance"} className={tab === "grievance" ? "tab active" : "tab"} onClick={() => setTab("grievance")}>
                    Municipal complaint
                  </button>
                  <button role="tab" aria-selected={tab === "rti"} className={tab === "rti" ? "tab active" : "tab"} onClick={() => setTab("rti")}>
                    RTI Form-A
                  </button>
                </div>

                <pre className="letter">{filled || (streaming > 0 ? "Writing…" : "")}{streaming > 0 && filled ? " …" : ""}</pre>

                <div className="actions">
                  <button className="linkbtn" onClick={copy} disabled={streaming > 0}>{copied ? "Copied" : "Copy text"}</button>
                  <button
                    className="linkbtn"
                    disabled={streaming > 0}
                    onClick={() => makePdf(currentTitle, filled, `makkalkural-${tab}.pdf`)}
                  >
                    Download PDF
                  </button>
                </div>

                <p className="tamil">{result.tamil_summary}</p>

                <button className="btn dark wide" onClick={() => setSubmitted(true)} disabled={streaming > 0}>
                  Submit to department (simulation)
                </button>
                {submitted && (
                  <p className="done">
                    Ready: your petition is prepared for <b>{result.department_name}</b>. This is a prototype, so nothing was
                    sent. Reference ID MK-{Date.now().toString().slice(-6)}.
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      <footer className="foot">
        MakkalKural (மக்கள் குரல்) is a prototype for the Scalar x Wispr Flow Collaboration Hackathon. Letters are AI drafts.
        Please check every detail before you submit them.
      </footer>
    </div>
  );
}