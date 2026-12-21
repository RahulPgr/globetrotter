import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUp,
  ArrowDown,
  Backpack,
  BedDouble,
  Bus,
  CalendarDays,
  Check,
  ChevronRight,
  CircleAlert,
  Compass,
  Copy,
  Crown,
  Eye,
  Globe2,
  Heart,
  IndianRupee,
  Link2,
  LogOut,
  Luggage,
  MapPin,
  Plus,
  Search,
  Share2,
  Sparkles,
  Ticket,
  Trash2,
  TrendingUp,
  Users,
  UtensilsCrossed,
  Wallet,
  X,
} from "lucide-react";

const API = "";
const FALLBACK_COVER =
  "https://images.unsplash.com/photo-1488646953014-85cb44e25828?auto=format&fit=crop&w=1400&q=80";
// Broken cover URLs fall back instead of showing a broken-image icon.
const onImgError = (e) => {
  if (!e.currentTarget.src.includes("photo-1488646953014")) {
    e.currentTarget.src = FALLBACK_COVER;
  }
};
// ₹ with paise when fractional (exact settle-up amounts), sign before ₹.
const inr = (n) => {
  const value = Number(n) || 0;
  const abs = Math.abs(value);
  const text = Number.isInteger(abs)
    ? abs.toLocaleString("en-IN")
    : abs.toLocaleString("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
  return `${value < 0 ? "−" : ""}₹${text}`;
};
const addDays = (iso, days) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
// Next stop defaults: day after the last stop departs, +2 days, capped at trip end.
const defaultStopDates = (trip, stops) => {
  const last = stops.length ? stops[stops.length - 1].departureDate : null;
  const arrivalDate = last ? addDays(last, 1) : trip.startDate;
  const departureDate =
    arrivalDate <= trip.endDate
      ? addDays(arrivalDate, 2) <= trip.endDate
        ? addDays(arrivalDate, 2)
        : trip.endDate
      : addDays(arrivalDate, 2);
  return { arrivalDate, departureDate };
};
const stopDateWarnings = (stops, arrivalDate, departureDate) => {
  const warnings = [];
  if (departureDate < arrivalDate)
    warnings.push("Departure is before arrival — swap those dates.");
  for (const s of stops) {
    if (arrivalDate < s.departureDate && departureDate > s.arrivalDate)
      warnings.push(
        `Overlaps ${s.cityName} (${fmtDate(s.arrivalDate)} → ${fmtDate(s.departureDate)}).`,
      );
  }
  const last = stops.length ? stops[stops.length - 1] : null;
  if (last && arrivalDate > addDays(last.departureDate, 1))
    warnings.push(`Gap after ${last.cityName} — some nights have no stop.`);
  return warnings;
};
const fmtDate = (s) =>
  s
    ? new Date(`${s}T00:00:00`).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
      })
    : "";
const todayPlus = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  // Local date, not UTC: toISOString() shifts back a day for IST mornings.
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

async function api(path, { method = "GET", body, token } = {}) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Network problem — check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const fallback =
      res.status === 401
        ? "Please sign in to continue."
        : res.status === 403
          ? "You do not have access to do that."
          : res.status === 404
            ? "That trip could not be found. Refresh and try again."
            : "Request failed — please try again in a moment.";
    const error = new Error(data.message || fallback);
    error.status = res.status;
    if (
      res.status === 401 &&
      token &&
      !path.startsWith("/api/auth/login") &&
      !path.startsWith("/api/auth/register")
    ) {
      window.dispatchEvent(new CustomEvent("gt-unauthorized"));
    }
    throw error;
  }
  return data;
}

function useCountUp(target, duration = 1400) {
  const [value, setValue] = useState(0);
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let raf;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting) return;
        observer.disconnect();
        const start = performance.now();
        const tick = (now) => {
          const p = Math.min(1, (now - start) / duration);
          setValue(Math.round(target * (1 - Math.pow(1 - p, 3))));
          if (p < 1) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      },
      { threshold: 0.4 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [target, duration]);
  return [ref, value];
}

function Stat({ value, suffix, label }) {
  const [ref, shown] = useCountUp(value);
  return (
    <div className="stat" ref={ref}>
      <strong>
        {shown.toLocaleString("en-IN")}
        {suffix}
      </strong>
      <span>{label}</span>
    </div>
  );
}

const CATEGORY_META = {
  transport: { label: "Transport", icon: Bus, color: "#ffb25e" },
  stay: { label: "Stay", icon: BedDouble, color: "#ff6b4a" },
  food: { label: "Food", icon: UtensilsCrossed, color: "#ffd166" },
  activities: { label: "Activities", icon: Ticket, color: "#2dd4bf" },
};
const ACTIVITY_ICONS = {
  sightseeing: Compass,
  transit: Bus,
  stay: BedDouble,
  food: UtensilsCrossed,
  activities: Ticket,
};

export default function App() {
  const [user, setUser] = useState(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem("gt_user") || "null");
      // A corrupt/tampered stored shape must not crash the header.
      return parsed &&
        typeof parsed.name === "string" &&
        parsed.name &&
        typeof parsed.email === "string"
        ? parsed
        : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState(() => localStorage.getItem("gt_token") || "");
  const [view, setView] = useState({ name: "home" });
  const [discover, setDiscover] = useState([]);
  const [myTrips, setMyTrips] = useState([]);
  const [tripData, setTripData] = useState(null);
  const [toast, setToast] = useState(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef(null);
  const [filters, setFilters] = useState({ search: "", tag: "all", maxBudget: "" });

  const toastTimer = useRef(null);
  const showToast = useCallback((message, type = "info") => {
    window.clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = window.setTimeout(() => setToast(null), 3600);
  }, []);

  const discoverSeq = useRef(0);
  const loadDiscover = useCallback(async () => {
    const seq = ++discoverSeq.current;
    const params = new URLSearchParams();
    if (filters.search) params.set("search", filters.search);
    if (filters.tag !== "all") params.set("tag", filters.tag);
    if (filters.maxBudget) params.set("maxBudget", filters.maxBudget);
    const data = await api(`/api/discover?${params}`, { token });
    // Ignore out-of-order responses while typing in search.
    if (seq === discoverSeq.current) setDiscover(data.trips);
  }, [filters, token]);

  const loadMine = useCallback(async () => {
    if (!token) return;
    const data = await api("/api/trips/mine", { token });
    setMyTrips(data.trips);
  }, [token]);

  const openTrip = useCallback(
    async (tripId, share = false, push = true) => {
      setLoading(true);
      try {
        const data = await api(
          share ? `/api/share/${tripId}` : `/api/trips/${tripId}`,
          {
            token,
          },
        );
        setTripData(data);
        setView({ name: share ? "share" : "trip", tripId });
        if (push) {
          window.history.pushState(
            {},
            "",
            share ? `/share/${tripId}` : `/trip/${tripId}`,
          );
        }
        window.scrollTo({ top: 0 });
      } catch (error) {
        showToast(error.message, "error");
      } finally {
        setLoading(false);
      }
    },
    [token, showToast],
  );

  useEffect(() => {
    // Initial data fetch on mount / filter change.
    loadDiscover().catch(() => {});
  }, [loadDiscover]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadMine().catch(() => {});
  }, [loadMine]);
  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
      setToken("");
      setMyTrips([]);
      localStorage.removeItem("gt_user");
      localStorage.removeItem("gt_token");
      setAuthOpen(true);
      showToast("Session expired — sign in again.", "error");
    };
    window.addEventListener("gt-unauthorized", onUnauthorized);
    return () => window.removeEventListener("gt-unauthorized", onUnauthorized);
  }, [showToast]);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener("scroll", onScroll, { passive: true });
    const openFromUrl = () => {
      const shareMatch = window.location.pathname.match(/^\/share\/([^/]+)$/);
      const tripMatch = window.location.pathname.match(/^\/trip\/([^/]+)$/);
      if (shareMatch) openTrip(decodeURIComponent(shareMatch[1]), true, false);
      else if (tripMatch) openTrip(decodeURIComponent(tripMatch[1]), false, false);
      else setView({ name: "home" });
    };
    openFromUrl();
    // Browser Back/Forward must change the view, not just the URL.
    window.addEventListener("popstate", openFromUrl);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("popstate", openFromUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goHome = (section) => {
    setView({ name: "home" });
    window.history.pushState({}, "", "/");
    window.setTimeout(() => {
      if (section)
        document.getElementById(section)?.scrollIntoView({ behavior: "smooth" });
      else window.scrollTo({ top: 0, behavior: "smooth" });
    }, 60);
  };

  const handleAuth = (data) => {
    setUser(data.user);
    setToken(data.token);
    localStorage.setItem("gt_user", JSON.stringify(data.user));
    localStorage.setItem("gt_token", data.token);
    setAuthOpen(false);
    showToast(`Welcome aboard, ${data.user.name.split(" ")[0]}! ✈️`, "success");
  };
  useEffect(() => {
    if (!accountOpen) return;
    const onPointerDown = (e) => {
      if (accountRef.current && !accountRef.current.contains(e.target))
        setAccountOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setAccountOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [accountOpen]);

  const logout = () => {
    setAccountOpen(false);
    setUser(null);
    setToken("");
    localStorage.removeItem("gt_user");
    localStorage.removeItem("gt_token");
    goHome();
  };

  const cloningRef = useRef(false);
  const cloneTrip = async (tripId) => {
    if (cloningRef.current) return;
    if (!user) {
      setAuthOpen(true);
      showToast("Sign in to clone this trip into your account.");
      return;
    }
    cloningRef.current = true;
    try {
      const data = await api(`/api/trips/${tripId}/clone`, {
        method: "POST",
        token,
        body: { startDate: todayPlus(14) },
      });
      setTripData(data);
      setView({ name: "trip", tripId: data.trip.id });
      window.history.pushState({}, "", `/trip/${data.trip.id}`);
      showToast("Trip cloned! Dates shifted — make it yours. 🎒", "success");
      loadMine().catch(() => {});
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      cloningRef.current = false;
    }
  };

  return (
    <div className="app">
      <header className={`nav ${scrolled ? "nav-scrolled" : ""}`}>
        <button
          className="brand"
          onClick={() => goHome()}
          aria-label="GlobeTrotter home"
        >
          <span className="brand-globe">
            <Globe2 size={22} />
          </span>
          <span>
            Globe<em>Trotter</em>
          </span>
        </button>
        <nav className="nav-links">
          <button onClick={() => goHome("discover")}>Discover</button>
          <button
            onClick={() => (user ? setView({ name: "mine" }) : setAuthOpen(true))}
          >
            My Trips
          </button>
          <button onClick={() => goHome("simulator")}>Simulator</button>
        </nav>
        <div className="nav-actions">
          {user ? (
            <>
              <button
                className="btn btn-coral btn-sm new-trip-btn"
                onClick={() => setCreateOpen(true)}
                aria-label="New Trip"
              >
                <Plus size={16} /> <span className="new-trip-label">New Trip</span>
              </button>
              <div className="account-wrap" ref={accountRef}>
                <button
                  type="button"
                  className="avatar avatar-btn"
                  aria-label={`Account menu for ${user.name}`}
                  aria-haspopup="menu"
                  aria-expanded={accountOpen}
                  onClick={() => setAccountOpen((open) => !open)}
                >
                  {user.name.charAt(0)}
                </button>
                {accountOpen && (
                  <div className="account-menu" role="menu">
                    <div className="account-head">
                      <span className="avatar">{user.name.charAt(0)}</span>
                      <div>
                        <strong>{user.name}</strong>
                        <span>{user.email}</span>
                        <span className="account-role">
                          {user.email.startsWith("organizer@")
                            ? "Trip Organizer"
                            : user.email.startsWith("collaborator@")
                              ? "Trip Collaborator"
                              : user.email.startsWith("explorer@")
                                ? "Public Explorer"
                                : "Traveller"}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountOpen(false);
                        loadMine().catch(() => {});
                        setView({ name: "mine" });
                      }}
                    >
                      <Luggage size={17} /> My Trips
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountOpen(false);
                        setCreateOpen(true);
                      }}
                    >
                      <Plus size={17} /> Create Trip
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountOpen(false);
                        goHome("discover");
                      }}
                    >
                      <Compass size={17} /> Discover trips
                    </button>
                    <button type="button" role="menuitem" onClick={logout}>
                      <LogOut size={17} /> Sign out
                    </button>
                  </div>
                )}
              </div>
              <button className="icon-btn" onClick={logout} aria-label="Sign out">
                <LogOut size={18} />
              </button>
            </>
          ) : (
            <button className="btn btn-coral btn-sm" onClick={() => setAuthOpen(true)}>
              Sign in
            </button>
          )}
        </div>
      </header>

      {loading && <div className="loading-bar" />}

      {view.name === "home" && (
        <Home
          discover={discover}
          filters={filters}
          setFilters={setFilters}
          openTrip={openTrip}
          cloneTrip={cloneTrip}
          user={user}
          onCreate={() => (user ? setCreateOpen(true) : setAuthOpen(true))}
        />
      )}
      {view.name === "mine" && (
        <MyTrips
          trips={myTrips}
          openTrip={openTrip}
          cloneTrip={cloneTrip}
          onCreate={() => setCreateOpen(true)}
          user={user}
        />
      )}
      {(view.name === "trip" || view.name === "share") && tripData && (
        <TripDetail
          key={`${view.name}-${tripData.trip.id}`}
          data={tripData}
          setData={setTripData}
          user={user}
          token={token}
          readOnly={view.name === "share"}
          cloneTrip={cloneTrip}
          showToast={showToast}
          goHome={goHome}
          openAuth={() => setAuthOpen(true)}
        />
      )}

      <footer className="footer">
        <div className="footer-big">CHASE THE HORIZON</div>
        <p>
          GlobeTrotter — plan multi-city trips, split every rupee fairly, clone
          community itineraries and pack like a pro.
        </p>
        <nav className="footer-links" aria-label="Footer">
          <button type="button" onClick={() => goHome("discover")}>
            Discover trips
          </button>
          <button
            type="button"
            onClick={() => (user ? setView({ name: "mine" }) : setAuthOpen(true))}
          >
            My Trips
          </button>
          <button type="button" onClick={() => goHome("simulator")}>
            Budget simulator
          </button>
          <button
            type="button"
            onClick={() => (user ? setCreateOpen(true) : setAuthOpen(true))}
          >
            Create a trip
          </button>
        </nav>
        <p className="footer-small">
          Demo accounts: organizer@globetrotter.demo / travel123 ·
          collaborator@globetrotter.demo / travel123
        </p>
      </footer>

      {authOpen && (
        <AuthModal
          onClose={() => setAuthOpen(false)}
          onAuth={handleAuth}
          showToast={showToast}
        />
      )}
      {createOpen && (
        <CreateTripModal
          token={token}
          onClose={() => setCreateOpen(false)}
          onCreated={(data) => {
            setCreateOpen(false);
            setTripData(data);
            setView({ name: "trip", tripId: data.trip.id });
            window.history.pushState({}, "", `/trip/${data.trip.id}`);
            loadMine().catch(() => {});
            showToast(
              "Trip created! Add stops, activities and your crew. 🗺️",
              "success",
            );
          }}
          showToast={showToast}
        />
      )}
      {toast && (
        <button
          type="button"
          className={`toast toast-${toast.type}`}
          onClick={() => setToast(null)}
          aria-live="polite"
        >
          <span className="toast-dot" aria-hidden="true" />
          {toast.message}
        </button>
      )}
    </div>
  );
}

function RouteArt() {
  return (
    <svg
      className="route-art"
      viewBox="0 0 560 300"
      role="img"
      aria-label="Animated route Ahmedabad to Udaipur to Jaipur"
    >
      <defs>
        <linearGradient id="routeGrad" x1="0" x2="1">
          <stop offset="0%" stopColor="#ffb25e" />
          <stop offset="55%" stopColor="#ff6b4a" />
          <stop offset="100%" stopColor="#2dd4bf" />
        </linearGradient>
      </defs>
      <path
        className="route-path"
        d="M52 250 C 150 120, 210 260, 300 160 S 450 60, 508 90"
        fill="none"
        stroke="url(#routeGrad)"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray="10 12"
      />
      {[
        { x: 52, y: 250, label: "Ahmedabad", sub: "Day 1", anchor: "start" },
        { x: 300, y: 160, label: "Udaipur", sub: "Day 2–3" },
        { x: 508, y: 90, label: "Jaipur", sub: "Day 4–6", anchor: "end" },
      ].map((p) => (
        <g key={p.label} className="route-stop">
          <circle cx={p.x} cy={p.y} r="26" className="route-pulse" />
          <circle
            cx={p.x}
            cy={p.y}
            r="9"
            fill="#fff7ea"
            stroke="#ff6b4a"
            strokeWidth="4"
          />
          <text
            x={p.x}
            y={p.y - 34}
            textAnchor={p.anchor || "middle"}
            className="route-label"
          >
            {p.label}
          </text>
          <text
            x={p.x}
            y={p.y - 16}
            textAnchor={p.anchor || "middle"}
            className="route-sub"
          >
            {p.sub}
          </text>
        </g>
      ))}
      <circle r="7" fill="#ffd166" className="route-plane">
        <animateMotion
          dur="7s"
          repeatCount="indefinite"
          path="M52 250 C 150 120, 210 260, 300 160 S 450 60, 508 90"
        />
      </circle>
    </svg>
  );
}

function Home({ discover, filters, setFilters, openTrip, cloneTrip, user, onCreate }) {
  const heroRef = useRef(null);
  const onMouseMove = (event) => {
    const node = heroRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    node.style.setProperty("--mx", x.toFixed(3));
    node.style.setProperty("--my", y.toFixed(3));
  };
  const tags = [
    ["all", "All trips"],
    ["under-10000", "Under ₹10k"],
    ["weekend", "Weekend trips"],
    ["5-day", "5-Day road trips"],
    ["beach", "Beach"],
    ["trekking", "Trekking"],
    ["heritage", "Heritage"],
  ];
  return (
    <main>
      <section className="hero" ref={heroRef} onMouseMove={onMouseMove}>
        <div className="hero-bg" />
        <img
          className="hero-photo hero-photo-main"
          src="https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=1600&q=80"
          alt="Road trip through golden mountains"
        />
        <img
          className="hero-photo hero-photo-card card-a"
          src="https://images.unsplash.com/photo-1477587458883-47145ed94245?auto=format&fit=crop&w=700&q=80"
          alt="Hawa Mahal Jaipur"
        />
        <img
          className="hero-photo hero-photo-card card-b"
          src="https://images.unsplash.com/photo-1512343879784-a960bf40e7f2?auto=format&fit=crop&w=700&q=80"
          alt="Goa beach"
        />
        <div className="hero-content">
          <p className="eyebrow">
            <Sparkles size={15} /> Smart multi-city trip &amp; budget planner
          </p>
          <h1>
            Plan the trip.
            <br />
            <span className="hero-italic">Split the bill.</span>
            <br />
            Chase the horizon.
          </h1>
          <p className="hero-sub">
            Build day-by-day itineraries across cities, watch your budget breathe in
            real time, settle who-owes-whom in one tap — or clone a community trip and
            leave this weekend.
          </p>
          <div className="hero-ctas">
            <button className="btn btn-coral btn-lg" onClick={onCreate}>
              Start planning <ArrowRight size={19} />
            </button>
            <a className="btn btn-ghost btn-lg" href="#discover">
              Explore community trips
            </a>
          </div>
          <div className="hero-stats">
            <Stat value={12800} suffix="+" label="trips planned" />
            <Stat value={940} suffix="" label="cities covered" />
            <Stat value={46} suffix="L" label="rupees split fairly" />
            <Stat value={98} suffix="%" label="budgets kept" />
          </div>
        </div>
        <div className="hero-route">
          <RouteArt />
          <p>Ahmedabad → Udaipur → Jaipur · 6 days · {inr(42000)} · split 3 ways</p>
        </div>
      </section>

      <div className="marquee" aria-hidden="true">
        <div className="marquee-track">
          {Array.from({ length: 2 }).map((_, i) => (
            <span key={i}>
              JAIPUR ✦ GOA ✦ MANALI ✦ ALLEPPEY ✦ UDAIPUR ✦ RANN OF KUTCH ✦ MUNNAR ✦
              SOLANG ✦ KOCHI ✦ PUNE ✦&nbsp;
            </span>
          ))}
        </div>
      </div>

      <section id="discover" className="section">
        <div className="section-head">
          <div>
            <p className="eyebrow">Community itineraries</p>
            <h2>
              Trips worth <em>stealing</em>
            </h2>
          </div>
          <p className="section-note">
            Real plans by real travellers. Clone any trip in one click, shift the dates,
            make it yours.
          </p>
        </div>
        <div className="filters">
          <label className="search-box">
            <Search size={18} />
            <input
              placeholder="Search city, trip, vibe…"
              aria-label="Search trips"
              maxLength={120}
              value={filters.search}
              onChange={(e) => setFilters({ ...filters, search: e.target.value })}
            />
          </label>
          <div className="filter-chips">
            {tags.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={filters.tag === value}
                className={`chip ${filters.tag === value ? "chip-active" : ""}`}
                onClick={() => setFilters({ ...filters, tag: value })}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="budget-filter">
            <span>Budget</span>
            <select
              className="budget-select"
              value={filters.maxBudget}
              onChange={(e) => setFilters({ ...filters, maxBudget: e.target.value })}
              aria-label="Maximum budget"
            >
              <option value="">Any budget</option>
              <option value="10000">≤ ₹10k</option>
              <option value="20000">≤ ₹20k</option>
              <option value="30000">≤ ₹30k</option>
              <option value="50000">≤ ₹50k</option>
            </select>
          </label>
        </div>

        {discover.length === 0 ? (
          <div className="empty">
            <Compass size={40} />
            <p>No trips match that filter yet. Try widening the budget.</p>
          </div>
        ) : (
          <div className="masonry">
            {discover.map((trip, index) => (
              <TripCard
                key={trip.id}
                trip={trip}
                tall={index % 3 === 0}
                onOpen={() => openTrip(trip.id)}
                onClone={() => cloneTrip(trip.id)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="section features">
        <div className="section-head">
          <div>
            <p className="eyebrow">Why GlobeTrotter</p>
            <h2>
              Everything a group trip <em>actually</em> needs
            </h2>
          </div>
        </div>
        <div className="feature-grid">
          {[
            {
              icon: MapPin,
              title: "Multi-city timeline",
              text: "Stops in sequence, day-by-day time blocks, and instant warnings when two plans collide.",
            },
            {
              icon: Wallet,
              title: "Live budget health",
              text: "Estimated vs actual per category with 80% alerts — before the trip eats your wallet.",
            },
            {
              icon: Users,
              title: "Split without drama",
              text: "Who paid, who shares, who owes whom — settled in the fewest possible transfers.",
            },
            {
              icon: Copy,
              title: "One-click remix",
              text: "Clone any public itinerary, shift dates, and your version is ready to edit.",
            },
            {
              icon: Backpack,
              title: "Smart packing",
              text: "Checklists auto-built from duration, season and activities — trek or beach, covered.",
            },
            {
              icon: TrendingUp,
              title: "Budget simulator",
              text: "Slide in an extra night or a hotel upgrade and watch per-person costs update live.",
            },
          ].map((f) => (
            <article className="feature-card" key={f.title}>
              <f.icon size={26} />
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="simulator" className="section">
        <Simulator
          baseBudget={42000}
          memberCount={3}
          days={6}
          title="Try the Budget Overrun Simulator"
          subtitle="The Royal Rajasthan trip: what if you stay longer and sleep fancier?"
        />
      </section>

      <section className="cta-band">
        <h2>Your next story starts with a route.</h2>
        <button className="btn btn-coral btn-lg" onClick={onCreate}>
          {user ? "Create my trip" : "Join free & plan"} <ArrowRight size={19} />
        </button>
      </section>
    </main>
  );
}

function TripCard({ trip, tall, onOpen, onClone }) {
  return (
    <article className={`trip-card ${tall ? "trip-card-tall" : ""}`}>
      <button
        className="trip-card-media"
        onClick={onOpen}
        aria-label={`Open ${trip.title}`}
      >
        <img src={trip.cover} alt={trip.title} loading="lazy" onError={onImgError} />
        <span className="trip-card-shade" />
        <span className="trip-card-badge">
          {trip.days} days · {inr(trip.totalBudget)}
        </span>
        <span className="trip-card-title">{trip.title}</span>
      </button>
      <div className="trip-card-body">
        <p className="trip-route">{trip.stops.join(" → ") || "Multi-city"}</p>
        <p className="trip-desc">{trip.description}</p>
        <div className="trip-meta">
          <span>
            <CalendarDays size={15} /> {fmtDate(trip.startDate)} –{" "}
            {fmtDate(trip.endDate)}
          </span>
          <span>
            <Users size={15} /> {trip.memberCount} · {inr(trip.perPerson)}/person
          </span>
        </div>
        <div className="trip-card-actions">
          <button className="btn btn-dark btn-sm" onClick={onOpen}>
            View plan <ChevronRight size={16} />
          </button>
          <button className="btn btn-outline btn-sm" onClick={onClone}>
            <Copy size={15} /> Clone trip
          </button>
        </div>
        <p className="trip-owner">by {trip.ownerName}</p>
      </div>
    </article>
  );
}

function Simulator({ baseBudget, memberCount, days, title, subtitle }) {
  const [extraNights, setExtraNights] = useState(0);
  const [hotelUpgrade, setHotelUpgrade] = useState(0);
  const [extraActivities, setExtraActivities] = useState(0);
  const stayBase = baseBudget * 0.3;
  const nightCost = days ? stayBase / days + 1400 : 2000;
  const total =
    baseBudget +
    extraNights * nightCost +
    (stayBase * hotelUpgrade) / 100 +
    extraActivities * 1800;
  const perPerson = total / Math.max(1, memberCount);
  const delta = total - baseBudget;
  return (
    <div className="simulator">
      <div className="simulator-copy">
        <p className="eyebrow">
          <TrendingUp size={15} /> Standout feature
        </p>
        <h2>{title}</h2>
        <p>{subtitle}</p>
        <div className="sim-result">
          <div>
            <span>New total</span>
            <strong>{inr(total)}</strong>
          </div>
          <div>
            <span>Per person ({memberCount})</span>
            <strong className="sim-per">{inr(perPerson)}</strong>
          </div>
          <div>
            <span>Change</span>
            <strong className={delta > 0 ? "sim-up" : ""}>
              {delta > 0 ? "+" : ""}
              {inr(delta)}
            </strong>
          </div>
        </div>
        <div className="sim-bar">
          <div
            className="sim-bar-fill"
            style={{
              width: `${Math.min(100, (total / Math.max(1, baseBudget * 1.8)) * 100)}%`,
            }}
          />
        </div>
      </div>
      <div className="simulator-controls">
        <label>
          <span>
            Extra nights <b>+{extraNights}</b>
          </span>
          <input
            type="range"
            aria-label="Extra nights"
            min="0"
            max="5"
            value={extraNights}
            onChange={(e) => setExtraNights(Number(e.target.value))}
          />
        </label>
        <label>
          <span>
            Hotel upgrade <b>+{hotelUpgrade}%</b>
          </span>
          <input
            type="range"
            aria-label="Hotel upgrade percent"
            min="0"
            max="100"
            step="10"
            value={hotelUpgrade}
            onChange={(e) => setHotelUpgrade(Number(e.target.value))}
          />
        </label>
        <label>
          <span>
            Extra paid activities <b>+{extraActivities}</b>
          </span>
          <input
            type="range"
            aria-label="Extra paid activities"
            min="0"
            max="6"
            value={extraActivities}
            onChange={(e) => setExtraActivities(Number(e.target.value))}
          />
        </label>
        <p className="sim-note">
          Base plan {inr(baseBudget)} · {days} days · stay estimated at 30% of budget.
        </p>
      </div>
    </div>
  );
}

function MyTrips({ trips, openTrip, cloneTrip, onCreate, user }) {
  return (
    <main className="section page-top">
      <div className="section-head">
        <div>
          <p className="eyebrow">Your travel board</p>
          <h2>
            {user ? `${user.name.split(" ")[0]}'s` : "My"} <em>trips</em>
          </h2>
        </div>
        <button className="btn btn-coral" onClick={onCreate}>
          <Plus size={17} /> New trip
        </button>
      </div>
      {trips.length === 0 ? (
        <div className="empty">
          <Luggage size={42} />
          <p>No trips yet. Create one or clone a community plan.</p>
          <button className="btn btn-coral" onClick={onCreate}>
            Create my first trip
          </button>
        </div>
      ) : (
        <div className="masonry">
          {trips.map((trip, i) => (
            <TripCard
              key={trip.id}
              trip={trip}
              tall={i % 3 === 1}
              onOpen={() => openTrip(trip.id)}
              onClone={() => cloneTrip(trip.id)}
            />
          ))}
        </div>
      )}
    </main>
  );
}

function TripDetail({
  data,
  setData,
  user,
  token,
  readOnly,
  cloneTrip,
  showToast,
  goHome,
  openAuth,
}) {
  const { trip, stops, activities, members, expenses, packing, budget } = data;
  const [tab, setTab] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get("tab");
    return ["itinerary", "budget", "simulator", "packing", "crew"].includes(requested)
      ? requested
      : "itinerary";
  });
  const canEdit = !readOnly && (trip.myRole === "owner" || trip.myRole === "editor");
  const isOwner = !readOnly && trip.myRole === "owner";

  const pendingRef = useRef(false);
  const refresh = async (promise, successMessage) => {
    // Double-clicks (vote toggle, add expense, delete…) must not fire twice.
    if (pendingRef.current) return null;
    pendingRef.current = true;
    try {
      const result = await promise;
      if (result && result.trip) setData(result);
      if (result && result.conflictWarning)
        showToast(`⚠️ ${result.conflictWarning}`, "error");
      else if (result && result.datesResynced)
        showToast("Dates updated to match new order 📅", "success");
      else if (successMessage) showToast(successMessage);
      return result;
    } catch (error) {
      showToast(error.message, "error");
      return null;
    } finally {
      pendingRef.current = false;
    }
  };
  const mutationInFlight = useRef(false);
  const call = (path, method, body) => {
    // A second mutation while one is in flight is a double-submit: drop it
    // (vote would toggle back off, expenses/stops would duplicate).
    if (method !== "GET") {
      if (mutationInFlight.current) return Promise.resolve(null);
      mutationInFlight.current = true;
      return api(path, { method, body, token }).finally(() => {
        mutationInFlight.current = false;
      });
    }
    return api(path, { method, body, token });
  };

  const shareLink = `${window.location.origin}/share/${trip.id}`;
  const copyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareLink);
      showToast("Share link copied! Anyone can view & clone. 🔗", "success");
    } catch {
      showToast(shareLink);
    }
  };

  const grouped = useMemo(() => {
    const map = new Map();
    activities.forEach((a) => {
      if (!map.has(a.date)) map.set(a.date, []);
      map.get(a.date).push(a);
    });
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [activities]);
  const conflictIds = useMemo(() => {
    const ids = new Set();
    activities.forEach((a) =>
      activities.forEach((b) => {
        if (
          a.id < b.id &&
          a.category !== "stay" &&
          b.category !== "stay" &&
          a.date === b.date &&
          a.startTime < b.endTime &&
          b.startTime < a.endTime
        ) {
          ids.add(a.id);
          ids.add(b.id);
        }
      }),
    );
    return ids;
  }, [activities]);

  return (
    <main className="trip-page">
      <section className="trip-hero">
        <img src={trip.cover} alt={trip.title} onError={onImgError} />
        <div className="trip-hero-shade" />
        <div className="trip-hero-content">
          <button className="back-link" onClick={() => goHome("discover")}>
            ← Back to discover
          </button>
          <p className="eyebrow">
            {readOnly
              ? "Shared itinerary · read only"
              : trip.isPublic
                ? "Public template"
                : "Private trip"}
            {trip.myRole ? ` · You are ${trip.myRole}` : ""}
          </p>
          <h1>{trip.title}</h1>
          <p className="trip-hero-route">{trip.stops.join("  →  ")}</p>
          <p className="trip-hero-desc">{trip.description}</p>
          <div className="trip-hero-meta">
            <span>
              <CalendarDays size={16} /> {fmtDate(trip.startDate)} –{" "}
              {fmtDate(trip.endDate)} · {trip.days} days
            </span>
            <span>
              <IndianRupee size={16} /> {inr(trip.totalBudget)} ·{" "}
              {inr(budget.perPersonBudget)}/person
            </span>
            <span>
              <Users size={16} /> {budget.memberCount} travellers
            </span>
          </div>
          <div className="trip-hero-actions">
            <button className="btn btn-coral" onClick={() => cloneTrip(trip.id)}>
              <Copy size={17} /> Clone / Remix this trip
            </button>
            {trip.isPublic && (
              <button className="btn btn-ghost" onClick={copyShare}>
                <Share2 size={17} /> Copy share link
              </button>
            )}
            {isOwner && (
              <button
                className="btn btn-ghost"
                onClick={() =>
                  refresh(
                    call(`/api/trips/${trip.id}`, "PATCH", {
                      isPublic: !trip.isPublic,
                    }),
                    trip.isPublic
                      ? "Trip is now private."
                      : "Published! Share link is live. 🌍",
                  )
                }
              >
                {trip.isPublic ? <Eye size={17} /> : <Globe2 size={17} />}
                {trip.isPublic ? "Unpublish" : "Publish template"}
              </button>
            )}
            {isOwner && (
              <button
                className="btn btn-ghost"
                onClick={async () => {
                  if (!window.confirm(`Delete "${trip.title}" permanently?`)) return;
                  const result = await refresh(
                    call(`/api/trips/${trip.id}`, "DELETE"),
                    "Trip deleted.",
                  );
                  if (result) goHome("discover");
                }}
              >
                <Trash2 size={17} /> Delete trip
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="trip-tabs" role="tablist">
        {[
          ["itinerary", "Itinerary", MapPin],
          ["budget", "Budget", Wallet],
          ["simulator", "Simulator", TrendingUp],
          ["packing", "Packing", Backpack],
          ["crew", "Crew", Users],
        ].map(([key, label, Icon]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? "tab-active" : ""}
            onClick={() => setTab(key)}
          >
            <Icon size={16} /> {label}
          </button>
        ))}
      </div>

      <section className="section trip-section">
        {tab === "itinerary" && (
          <ItineraryTab
            trip={trip}
            stops={stops}
            grouped={grouped}
            conflictIds={conflictIds}
            members={members}
            user={user}
            canEdit={canEdit}
            refresh={refresh}
            call={call}
            openAuth={openAuth}
          />
        )}
        {tab === "budget" && (
          <BudgetTab
            trip={trip}
            budget={budget}
            expenses={expenses}
            members={members}
            canEdit={canEdit}
            refresh={refresh}
            call={call}
          />
        )}
        {tab === "simulator" && (
          <Simulator
            baseBudget={trip.totalBudget}
            memberCount={budget.memberCount}
            days={trip.days}
            title="Budget Overrun Simulator"
            subtitle={`What if "${trip.title}" gets one more night and a fancier stay?`}
          />
        )}
        {tab === "packing" && (
          <PackingTab
            trip={trip}
            packing={packing}
            canEdit={canEdit}
            refresh={refresh}
            call={call}
          />
        )}
        {tab === "crew" && (
          <CrewTab
            trip={trip}
            members={members}
            isOwner={isOwner}
            refresh={refresh}
            call={call}
            showToast={showToast}
          />
        )}
      </section>
    </main>
  );
}

function ItineraryTab({
  trip,
  stops,
  grouped,
  conflictIds,
  user,
  canEdit,
  refresh,
  call,
  openAuth,
}) {
  const [stopForm, setStopForm] = useState(() => ({
    cityName: "",
    ...defaultStopDates(trip, stops),
  }));
  const formWarnings = stopDateWarnings(
    stops,
    stopForm.arrivalDate,
    stopForm.departureDate,
  );
  const sequenceWarnings = stops.flatMap((s, i) =>
    i === 0
      ? []
      : stopDateWarnings(stops.slice(0, i), s.arrivalDate, s.departureDate).map(
          (w) => `${s.cityName}: ${w}`,
        ),
  );
  const [actForm, setActForm] = useState({
    title: "",
    category: "sightseeing",
    date: trip.startDate,
    startTime: "10:00",
    endTime: "12:00",
    estimatedCost: "",
    stopId: "",
    status: "confirmed",
  });
  const cityOf = (stopId) => (stops.find((s) => s.id === stopId) || {}).cityName || "";

  return (
    <div className="itinerary-grid">
      <div>
        <h3 className="panel-title">
          <MapPin size={19} /> Route timeline
        </h3>
        <div className="route-timeline">
          {stops.map((stop, i) => (
            <div className="route-node" key={stop.id}>
              <span className="route-dot">{i + 1}</span>
              <div className="route-node-body">
                <strong>{stop.cityName}</strong>
                <span>
                  {fmtDate(stop.arrivalDate)} → {fmtDate(stop.departureDate)}
                </span>
                {stop.notes && <p>{stop.notes}</p>}
              </div>
              {canEdit && (
                <span className="node-actions">
                  <button
                    aria-label="Move stop up"
                    disabled={i === 0}
                    onClick={() =>
                      refresh(
                        call(`/api/trips/${trip.id}/stops/${stop.id}`, "PATCH", {
                          move: "up",
                        }),
                      )
                    }
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    aria-label="Move stop down"
                    disabled={i === stops.length - 1}
                    onClick={() =>
                      refresh(
                        call(`/api/trips/${trip.id}/stops/${stop.id}`, "PATCH", {
                          move: "down",
                        }),
                      )
                    }
                  >
                    <ArrowDown size={15} />
                  </button>
                  <button
                    aria-label="Delete stop"
                    onClick={() =>
                      refresh(
                        call(`/api/trips/${trip.id}/stops/${stop.id}`, "DELETE"),
                        "Stop removed.",
                      )
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                </span>
              )}
            </div>
          ))}
          {stops.length === 0 && (
            <p className="muted">No stops yet — add your first city.</p>
          )}
        </div>
        {sequenceWarnings.map((w) => (
          <p className="stop-warning" key={w}>
            ⚠️ {w}
          </p>
        ))}

        {canEdit && (
          <form
            className="mini-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const result = await refresh(
                call(`/api/trips/${trip.id}/stops`, "POST", stopForm),
                "Stop added to the route. 📍",
              );
              if (result) {
                const fresh = await call(`/api/trips/${trip.id}`, "GET").catch(
                  () => null,
                );
                if (fresh) refresh(Promise.resolve(fresh));
                setStopForm({
                  cityName: "",
                  ...defaultStopDates(trip, [
                    ...stops,
                    { departureDate: stopForm.departureDate },
                  ]),
                });
              }
            }}
          >
            <h4>Add a stop</h4>
            <input
              required
              placeholder="City name"
              aria-label="City name"
              maxLength={80}
              value={stopForm.cityName}
              onChange={(e) => setStopForm({ ...stopForm, cityName: e.target.value })}
            />
            <div className="form-row">
              <label>
                Arrive
                <input
                  type="date"
                  value={stopForm.arrivalDate}
                  onChange={(e) =>
                    setStopForm({ ...stopForm, arrivalDate: e.target.value })
                  }
                />
              </label>
              <label>
                Depart
                <input
                  type="date"
                  value={stopForm.departureDate}
                  onChange={(e) =>
                    setStopForm({ ...stopForm, departureDate: e.target.value })
                  }
                />
              </label>
            </div>
            {formWarnings.map((w) => (
              <p className="stop-warning" key={w}>
                ⚠️ {w} You can still add it.
              </p>
            ))}
            <button className="btn btn-dark btn-sm">
              <Plus size={15} /> Add stop
            </button>
          </form>
        )}

        <h3 className="panel-title" style={{ marginTop: 32 }}>
          <CalendarDays size={19} /> Day by day
        </h3>
        {grouped.map(([date, dayActivities]) => (
          <div className="day-group" key={date}>
            <h4>
              {new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", {
                weekday: "short",
                day: "numeric",
                month: "short",
              })}
            </h4>
            {dayActivities.map((a) => {
              const Icon = ACTIVITY_ICONS[a.category] || Ticket;
              const voted = user && a.votes.includes(user.id);
              return (
                <article
                  className={`activity ${conflictIds.has(a.id) ? "activity-conflict" : ""}`}
                  key={a.id}
                >
                  <span className="activity-icon">
                    <Icon size={18} />
                  </span>
                  <div className="activity-body">
                    <strong>{a.title}</strong>
                    <span>
                      {a.startTime}–{a.endTime}
                      {cityOf(a.stopId) ? ` · ${cityOf(a.stopId)}` : ""} · est.{" "}
                      {inr(a.estimatedCost)}
                      {a.actualCost != null ? ` · actual ${inr(a.actualCost)}` : ""}
                      {a.status === "suggested" ? " · suggested" : ""}
                    </span>
                    {conflictIds.has(a.id) && (
                      <span className="conflict-note">
                        <CircleAlert size={14} /> Time conflict with another activity
                      </span>
                    )}
                  </div>
                  <button
                    className={`vote-btn ${voted ? "voted" : ""}`}
                    onClick={() =>
                      user
                        ? refresh(
                            call(
                              `/api/trips/${trip.id}/activities/${a.id}/vote`,
                              "POST",
                            ),
                          )
                        : openAuth()
                    }
                    aria-label={`Vote for ${a.title}`}
                    aria-pressed={Boolean(voted)}
                  >
                    <Heart size={16} fill={voted ? "currentColor" : "none"} />{" "}
                    {a.votes.length}
                  </button>
                  {canEdit && (
                    <button
                      className="icon-btn danger"
                      aria-label="Delete activity"
                      onClick={() =>
                        refresh(
                          call(`/api/trips/${trip.id}/activities/${a.id}`, "DELETE"),
                          "Activity removed.",
                        )
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        ))}
        {grouped.length === 0 && <p className="muted">No activities yet.</p>}
      </div>

      <aside>
        {canEdit ? (
          <form
            className="mini-form sticky-panel"
            onSubmit={async (e) => {
              e.preventDefault();
              const result = await refresh(
                call(`/api/trips/${trip.id}/activities`, "POST", {
                  ...actForm,
                  stopId: actForm.stopId || (stops[0] || {}).id,
                }),
              );
              if (result) {
                const fresh = await call(`/api/trips/${trip.id}`, "GET").catch(
                  () => null,
                );
                if (fresh)
                  refresh(
                    Promise.resolve(fresh),
                    result.conflictWarning ? undefined : "Activity added. ✨",
                  );
                setActForm({ ...actForm, title: "", estimatedCost: "" });
              }
            }}
          >
            <h4>
              <Plus size={16} /> Add activity / suggestion
            </h4>
            <input
              required
              placeholder="e.g. Sunset boat ride"
              aria-label="Activity title"
              maxLength={140}
              value={actForm.title}
              onChange={(e) => setActForm({ ...actForm, title: e.target.value })}
            />
            <div className="form-row">
              <label>
                Category
                <select
                  value={actForm.category}
                  onChange={(e) => setActForm({ ...actForm, category: e.target.value })}
                >
                  <option value="sightseeing">Sightseeing</option>
                  <option value="transit">Transit</option>
                  <option value="stay">Stay</option>
                  <option value="food">Food</option>
                  <option value="activities">Activities</option>
                </select>
              </label>
              <label>
                City
                <select
                  value={actForm.stopId}
                  onChange={(e) => setActForm({ ...actForm, stopId: e.target.value })}
                >
                  <option value="">First stop</option>
                  {stops.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.cityName}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Date
              <input
                type="date"
                value={actForm.date}
                onChange={(e) => setActForm({ ...actForm, date: e.target.value })}
              />
            </label>
            <div className="form-row">
              <label>
                Start
                <input
                  type="time"
                  value={actForm.startTime}
                  onChange={(e) =>
                    setActForm({ ...actForm, startTime: e.target.value })
                  }
                />
              </label>
              <label>
                End
                <input
                  type="time"
                  value={actForm.endTime}
                  onChange={(e) => setActForm({ ...actForm, endTime: e.target.value })}
                />
              </label>
            </div>
            <label>
              Estimated cost (₹)
              <input
                type="number"
                min="0"
                step="0.01"
                placeholder="1500"
                value={actForm.estimatedCost}
                onChange={(e) =>
                  setActForm({ ...actForm, estimatedCost: e.target.value })
                }
              />
            </label>
            <label>
              Type
              <select
                value={actForm.status}
                onChange={(e) => setActForm({ ...actForm, status: e.target.value })}
              >
                <option value="confirmed">Confirmed plan</option>
                <option value="suggested">Suggestion (crew votes)</option>
              </select>
            </label>
            <button className="btn btn-coral">Add to itinerary</button>
            <p className="muted small">
              Overlapping time blocks trigger an instant conflict warning.
            </p>
          </form>
        ) : (
          <div className="mini-form sticky-panel">
            <h4>Love this plan?</h4>
            <p className="muted">
              Clone it into your account and edit every stop, activity and rupee.
            </p>
          </div>
        )}
      </aside>
    </div>
  );
}

function BudgetTab({ trip, budget, expenses, members, canEdit, refresh, call }) {
  const activeMembers = members.filter((m) => m.status === "active" && m.userId);
  const [form, setForm] = useState({
    title: "",
    amount: "",
    category: "food",
    paidBy: "",
  });
  const nameOf = (id) => (members.find((m) => m.userId === id) || {}).name || "Member";
  return (
    <div>
      <div className="budget-summary">
        <div>
          <span>Total budget</span>
          <strong>{inr(budget.totalBudget)}</strong>
        </div>
        <div>
          <span>Estimated</span>
          <strong>{inr(budget.totalEstimated)}</strong>
        </div>
        <div>
          <span>Actual spent</span>
          <strong>{inr(budget.totalActual)}</strong>
        </div>
        <div>
          <span>Remaining</span>
          <strong className={budget.remaining < 0 ? "sim-up" : "sim-per"}>
            {inr(budget.remaining)}
          </strong>
        </div>
      </div>
      <div className="budget-bars">
        {budget.categories.map((c) => {
          const meta = CATEGORY_META[c.category];
          const Icon = meta.icon;
          return (
            <article
              className={`budget-card ${c.alert ? "budget-alert" : ""}`}
              key={c.category}
            >
              <div className="budget-card-head">
                <span className="budget-icon" style={{ background: meta.color }}>
                  <Icon size={18} />
                </span>
                <div>
                  <strong>{meta.label}</strong>
                  <span>cap {inr(c.cap)}</span>
                </div>
                <b>{c.pct}%</b>
              </div>
              <div className="health-bar">
                <div
                  className="health-fill"
                  style={{
                    width: `${Math.min(100, c.pct)}%`,
                    background: c.over ? "#ff4d4d" : c.alert ? "#ffb25e" : meta.color,
                  }}
                />
                <span
                  className="health-marker"
                  style={{ left: "80%" }}
                  title="80% alert line"
                />
              </div>
              <p>
                Actual <b>{inr(c.actual)}</b> · Estimated {inr(c.estimated)}
                {c.over && <span className="alert-text"> · Over cap!</span>}
                {!c.over && c.alert && (
                  <span className="alert-text"> · 80%+ of cap — careful!</span>
                )}
              </p>
            </article>
          );
        })}
      </div>

      <div className="split-grid">
        <div>
          <h3 className="panel-title">
            <Wallet size={19} /> Shared expenses
          </h3>
          {expenses.length === 0 && <p className="muted">No shared expenses yet.</p>}
          {expenses.map((e) => (
            <article className="expense-row" key={e.id}>
              <div>
                <strong>{e.title}</strong>
                <span>
                  {(CATEGORY_META[e.category] || { label: e.category }).label} · paid by{" "}
                  {nameOf(e.paidBy)} · split {e.splitAmong.length} ways
                </span>
              </div>
              <b>{inr(e.amount)}</b>
              {canEdit && (
                <button
                  className="icon-btn danger"
                  aria-label="Delete expense"
                  onClick={() =>
                    refresh(
                      call(`/api/trips/${trip.id}/expenses/${e.id}`, "DELETE"),
                      "Expense removed.",
                    )
                  }
                >
                  <Trash2 size={16} />
                </button>
              )}
            </article>
          ))}
          {canEdit && (
            <form
              className="mini-form"
              onSubmit={async (e) => {
                e.preventDefault();
                const result = await refresh(
                  call(`/api/trips/${trip.id}/expenses`, "POST", {
                    ...form,
                    amount: Number(form.amount),
                  }),
                  "Expense added & split. 🧾",
                );
                if (result)
                  setForm({ title: "", amount: "", category: "food", paidBy: "" });
              }}
            >
              <h4>
                <Plus size={16} /> Add shared expense
              </h4>
              <input
                required
                placeholder="e.g. Fuel + tolls"
                aria-label="Expense title"
                maxLength={140}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
              <div className="form-row">
                <label>
                  Amount (₹)
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={form.amount}
                    onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  />
                </label>
                <label>
                  Category
                  <select
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                  >
                    {Object.entries(CATEGORY_META).map(([key, meta]) => (
                      <option key={key} value={key}>
                        {meta.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                Paid by
                <select
                  value={form.paidBy}
                  onChange={(e) => setForm({ ...form, paidBy: e.target.value })}
                >
                  <option value="">Me</option>
                  {activeMembers.map((m) => (
                    <option key={m.id} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn btn-coral">Add & split equally</button>
            </form>
          )}
        </div>
        <aside className="settle-panel">
          <h3 className="panel-title">
            <Users size={19} /> Who owes whom
          </h3>
          {budget.settlements.length === 0 ? (
            <p className="muted">All settled up. Nobody owes anybody. 🎉</p>
          ) : (
            budget.settlements.map((s, i) => (
              <div className="settle-row" key={i}>
                <span>
                  <b>{s.fromName}</b> pays <b>{s.toName}</b>
                </span>
                <strong>{inr(s.amount)}</strong>
              </div>
            ))
          )}
          <h4 style={{ marginTop: 22 }}>Balances</h4>
          {budget.balances.map((b) => (
            <div className="settle-row" key={b.userId}>
              <span>{b.name}</span>
              <strong className={b.amount >= 0 ? "sim-per" : "sim-up"}>
                {b.amount >= 0 ? "+" : "−"}
                {inr(Math.abs(b.amount))}
              </strong>
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}

function PackingTab({ trip, packing, canEdit, refresh, call }) {
  const [label, setLabel] = useState("");
  const done = packing.filter((p) => p.checked).length;
  const pct = packing.length ? Math.round((done / packing.length) * 100) : 0;
  const groups = useMemo(() => {
    const map = new Map();
    packing.forEach((p) => {
      if (!map.has(p.category)) map.set(p.category, []);
      map.get(p.category).push(p);
    });
    return [...map.entries()];
  }, [packing]);
  return (
    <div className="packing-wrap">
      <div className="packing-head">
        <div>
          <h3 className="panel-title">
            <Backpack size={20} /> Smart packing list
          </h3>
          <p className="muted">
            Auto-built from trip length, {trip.season} season and your activities.
          </p>
        </div>
        <div className="packing-progress">
          <strong>{pct}% packed</strong>
          <div className="health-bar">
            <div
              className="health-fill"
              style={{ width: `${pct}%`, background: "#2dd4bf" }}
            />
          </div>
          <span>
            {done}/{packing.length} items
          </span>
        </div>
      </div>
      {canEdit && (
        <div className="packing-actions">
          <button
            className="btn btn-dark btn-sm"
            onClick={() =>
              refresh(
                call(`/api/trips/${trip.id}/packing/generate`, "POST"),
                "Smart list refreshed. 🎒",
              )
            }
          >
            <Sparkles size={15} /> Auto-generate smart list
          </button>
          <form
            className="inline-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const result = await refresh(
                call(`/api/trips/${trip.id}/packing`, "POST", { label }),
                "Item added.",
              );
              if (result) setLabel("");
            }}
          >
            <input
              required
              placeholder="Add custom item…"
              aria-label="Custom packing item"
              maxLength={120}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <button className="btn btn-coral btn-sm">
              <Plus size={15} /> Add
            </button>
          </form>
        </div>
      )}
      {packing.length === 0 && (
        <p className="muted">Nothing here yet — hit auto-generate.</p>
      )}
      <div className="packing-groups">
        {groups.map(([category, items]) => (
          <div className="packing-group" key={category}>
            <h4>{category}</h4>
            {items.map((item) => (
              <label
                className={`pack-item ${item.checked ? "pack-done" : ""}`}
                key={item.id}
              >
                <input
                  type="checkbox"
                  checked={item.checked}
                  disabled={!canEdit}
                  onChange={(e) =>
                    refresh(
                      call(`/api/trips/${trip.id}/packing/${item.id}`, "PATCH", {
                        checked: e.target.checked,
                      }),
                    )
                  }
                />
                <span className="pack-check">
                  <Check size={14} />
                </span>
                <span>
                  {item.label}
                  {item.auto ? " · auto" : ""}
                </span>
                {canEdit && (
                  <button
                    type="button"
                    className="icon-btn danger"
                    aria-label="Remove item"
                    onClick={(e) => {
                      e.preventDefault();
                      refresh(
                        call(`/api/trips/${trip.id}/packing/${item.id}`, "DELETE"),
                      );
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </label>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function CrewTab({ trip, members, isOwner, refresh, call, showToast }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("editor");
  return (
    <div className="crew-wrap">
      <h3 className="panel-title">
        <Users size={20} /> Trip crew & roles
      </h3>
      <p className="muted">
        Organizer controls everything · Collaborators (editors) suggest, vote, add
        expenses & edit schedules · Viewers watch the plan unfold.
      </p>
      <div className="crew-list">
        {members.map((m) => (
          <article className="crew-row" key={m.id}>
            <span className="avatar">
              {(m.name || m.email || "?").charAt(0).toUpperCase()}
            </span>
            <div>
              <strong>{m.name}</strong>
              {m.email && <span>{m.email}</span>}
            </div>
            <span className={`role-badge role-${m.role}`}>
              {m.role === "owner" && <Crown size={13} />} {m.role}
              {m.status === "invited" ? " · invited" : ""}
            </span>
            {isOwner && m.role !== "owner" && (
              <button
                className="icon-btn danger"
                aria-label="Remove member"
                onClick={() =>
                  refresh(
                    call(`/api/trips/${trip.id}/members/${m.id}`, "DELETE"),
                    "Member removed.",
                  )
                }
              >
                <Trash2 size={16} />
              </button>
            )}
          </article>
        ))}
      </div>
      {isOwner && (
        <form
          className="mini-form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const result = await call(`/api/trips/${trip.id}/members`, "POST", {
                email,
                role,
              });
              if (result.trip) refresh(Promise.resolve(result));
              showToast(result.message || "Invite sent.");
              setEmail("");
            } catch (error) {
              showToast(error.message, "error");
            }
          }}
        >
          <h4>
            <Link2 size={16} /> Invite a collaborator
          </h4>
          <input
            required
            type="email"
            placeholder="friend@example.com"
            aria-label="Invite email"
            maxLength={120}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <label>
            Role
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="editor">Collaborator (editor)</option>
              <option value="viewer">Viewer</option>
            </select>
          </label>
          <button className="btn btn-coral">Send invite</button>
          <p className="muted small">
            New users join automatically when they register with the invited email.
          </p>
        </form>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <button className="icon-btn modal-close" onClick={onClose} aria-label="Close">
          <X size={19} />
        </button>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

function AuthModal({ onClose, onAuth, showToast }) {
  const [mode, setMode] = useState("login");
  const [form, setForm] = useState({
    name: "",
    email: "organizer@globetrotter.demo",
    password: "travel123",
  });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const data = await api(
        mode === "login" ? "/api/auth/login" : "/api/auth/register",
        {
          method: "POST",
          body: form,
        },
      );
      onAuth(data);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={mode === "login" ? "Welcome back, traveller" : "Join GlobeTrotter"}
      onClose={onClose}
    >
      <form className="modal-form" onSubmit={submit}>
        {mode === "register" && (
          <label>
            Your name
            <input
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Rahul Prajapati"
            />
          </label>
        )}
        <label>
          Email
          <input
            required
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </label>
        <label>
          Password
          <input
            required
            type="password"
            minLength={mode === "register" ? 8 : undefined}
            maxLength={128}
            autoComplete={mode === "register" ? "new-password" : "current-password"}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </label>
        <button className="btn btn-coral btn-lg" disabled={busy}>
          {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
        </button>
        <p className="muted small center">
          Demo pre-filled — just tap Sign in. Or{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => setMode(mode === "login" ? "register" : "login")}
          >
            {mode === "login" ? "create an account" : "sign in instead"}
          </button>
        </p>
      </form>
    </Modal>
  );
}

function CreateTripModal({ token, onClose, onCreated, showToast }) {
  const [form, setForm] = useState({
    title: "",
    description: "",
    startDate: todayPlus(14),
    endDate: todayPlus(18),
    totalBudget: 25000,
    season: "winter",
    isPublic: true,
    stopsText: "Ahmedabad, Udaipur, Jaipur",
  });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const data = await api("/api/trips", {
        method: "POST",
        token,
        body: {
          ...form,
          totalBudget: Number(form.totalBudget),
          stops: form.stopsText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          tags: ["road-trip"],
        },
      });
      onCreated(data);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Create a new trip" onClose={onClose}>
      <form className="modal-form" onSubmit={submit}>
        <label>
          Trip title
          <input
            required
            maxLength={120}
            placeholder="e.g. Royal Rajasthan Road Trip"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </label>
        <label>
          Description
          <textarea
            rows="2"
            placeholder="What's the vibe?"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </label>
        <label>
          Cities in order (comma separated)
          <input
            value={form.stopsText}
            onChange={(e) => setForm({ ...form, stopsText: e.target.value })}
          />
        </label>
        <div className="form-row">
          <label>
            Start
            <input
              type="date"
              value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
            />
          </label>
          <label>
            End
            <input
              type="date"
              value={form.endDate}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })}
            />
          </label>
        </div>
        <div className="form-row">
          <label>
            Total budget (₹)
            <input
              type="number"
              min="0"
              step="500"
              value={form.totalBudget}
              onChange={(e) => setForm({ ...form, totalBudget: e.target.value })}
            />
          </label>
          <label>
            Season
            <select
              value={form.season}
              onChange={(e) => setForm({ ...form, season: e.target.value })}
            >
              <option value="winter">Winter</option>
              <option value="summer">Summer</option>
              <option value="monsoon">Monsoon</option>
              <option value="spring">Spring</option>
            </select>
          </label>
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={form.isPublic}
            onChange={(e) => setForm({ ...form, isPublic: e.target.checked })}
          />
          Publish as public template (others can clone it)
        </label>
        <button className="btn btn-coral btn-lg" disabled={busy}>
          {busy ? "Creating…" : "Create trip 🗺️"}
        </button>
      </form>
    </Modal>
  );
}
