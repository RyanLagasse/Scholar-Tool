import { useState, useEffect, useRef, useCallback } from "react";
import * as d3 from "d3";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, BarChart, Bar, Cell, CartesianGrid } from "recharts";

const AUTHOR_ID = "2360173738";
const API_BASE = "https://api.semanticscholar.org/graph/v1";

// ── Color palette: dark academia meets neon research ──
const COLORS = {
  bg: "#0a0e17",
  surface: "#111827",
  surfaceHover: "#1a2235",
  border: "#1e293b",
  text: "#e2e8f0",
  textMuted: "#94a3b8",
  accent: "#22d3ee",
  accentDim: "rgba(34,211,238,0.15)",
  warm: "#f472b6",
  warmDim: "rgba(244,114,182,0.15)",
  gold: "#fbbf24",
  green: "#34d399",
  purple: "#a78bfa",
  orange: "#fb923c",
  chartColors: ["#22d3ee", "#f472b6", "#fbbf24", "#34d399", "#a78bfa", "#fb923c", "#f87171", "#818cf8"],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      if (res.status === 429) {
        await sleep(2000 * (i + 1));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(1000 * (i + 1));
    }
  }
}

// ── Main App ──
export default function App() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState("network");
  const [loadingStatus, setLoadingStatus] = useState("Fetching author data...");

  useEffect(() => {
    (async () => {
      try {
        setLoadingStatus("Fetching author profile...");
        const author = await fetchWithRetry(
          `${API_BASE}/author/${AUTHOR_ID}?fields=name,paperCount,citationCount,hIndex,papers.title,papers.year,papers.citationCount,papers.authors,papers.venue,papers.externalIds,papers.url,papers.influentialCitationCount`
        );

        setLoadingStatus("Processing co-author network...");
        await sleep(100);

        // helper to pick a canonical name when an author appears with variations
        const nameRegistry = new Map();
        function isInitialName(n) {
          return /^[A-Z]\.(\s|$)/.test(n);
        }
        function chooseBetterName(a, b) {
          if (!a) return b;
          if (!b) return a;
          if (a === b) return a;
          // prefer non-initial over initial
          if (isInitialName(a) && !isInitialName(b)) return b;
          if (isInitialName(b) && !isInitialName(a)) return a;
          // prefer the one with more words (likely full first name)
          const aWords = a.split(" ").length;
          const bWords = b.split(" ").length;
          if (bWords > aWords) return b;
          if (aWords > bWords) return a;
          // fallback to longer string
          return a.length >= b.length ? a : b;
        }
        function registerName(id, name) {
          if (!id) return name;
          const prev = nameRegistry.get(id);
          const best = chooseBetterName(prev, name);
          if (best !== prev) nameRegistry.set(id, best);
          return best;
        }

        // Build co-author data
        const coauthorMap = new Map();
        const paperNodes = [];
        const papersByYear = {};

        for (const paper of author.papers || []) {
          if (!paper.year) continue;
          paperNodes.push({
            id: paper.paperId,
            title: paper.title,
            year: paper.year,
            citations: paper.citationCount || 0,
            venue: paper.venue || "Preprint",
            authors: (paper.authors || []).map((a) => registerName(a.authorId, a.name)),
            url: paper.url,
            influential: paper.influentialCitationCount || 0,
          });

          if (!papersByYear[paper.year]) papersByYear[paper.year] = [];
          papersByYear[paper.year].push(paper);

          for (const coauthor of paper.authors || []) {
            if (coauthor.authorId === AUTHOR_ID) continue;
            if (!coauthor.authorId) continue;
            const key = coauthor.authorId;
            const canonical = registerName(key, coauthor.name || "Unknown");
            if (!coauthorMap.has(key)) {
              coauthorMap.set(key, { id: key, name: canonical, papers: [], count: 0 });
            }
            const entry = coauthorMap.get(key);
            // update entry name in case we found a fuller version
            entry.name = registerName(key, entry.name);
            entry.papers.push(paper.title);
            entry.count++;
          }
        }

        // Fetch affiliations for top coauthors
        setLoadingStatus("Fetching collaborator affiliations...");
        const topCoauthors = [...coauthorMap.values()].sort((a, b) => b.count - a.count).slice(0, 30);
        const coauthorIds = topCoauthors.map((c) => c.id);

        let affiliationData = [];
        try {
          // Batch fetch
          const batchSize = 10;
          for (let i = 0; i < coauthorIds.length; i += batchSize) {
            const batch = coauthorIds.slice(i, i + batchSize);
            const batchResults = await Promise.allSettled(
              batch.map((id) => fetchWithRetry(`${API_BASE}/author/${id}?fields=name,affiliations`))
            );
            for (const result of batchResults) {
              if (result.status === "fulfilled" && result.value) {
                affiliationData.push(result.value);
              }
            }
            if (i + batchSize < coauthorIds.length) await sleep(500);
          }
        } catch (e) {
          console.warn("Affiliation fetch partial failure:", e);
        }

        // Merge affiliations
        const affiliationMap = new Map();
        for (const aff of affiliationData) {
          if (aff.affiliations && aff.affiliations.length > 0) {
            const entry = coauthorMap.get(aff.authorId);
            if (entry) entry.affiliation = aff.affiliations[0];
            for (const a of aff.affiliations) {
              affiliationMap.set(a, (affiliationMap.get(a) || 0) + 1);
            }
          }
        }

        // Citation timeline
        const timeline = Object.entries(papersByYear)
          .map(([year, papers]) => ({
            year: parseInt(year),
            papers: papers.length,
            citations: papers.reduce((s, p) => s + (p.citationCount || 0), 0),
          }))
          .sort((a, b) => a.year - b.year);

        // Venue distribution
        const venueMap = new Map();
        for (const p of author.papers || []) {
          const v = p.venue || "Preprint/Other";
          venueMap.set(v, (venueMap.get(v) || 0) + 1);
        }
        const venues = [...venueMap.entries()]
          .map(([name, count]) => ({ name: name.length > 30 ? name.slice(0, 28) + "…" : name, fullName: name, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10);

        setData({
          author,
          coauthors: [...coauthorMap.values()].sort((a, b) => b.count - a.count),
          papers: paperNodes.sort((a, b) => b.citations - a.citations),
          timeline,
          venues,
          affiliations: [...affiliationMap.entries()]
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 15),
        });
        setLoading(false);
      } catch (e) {
        console.error(e);
        setError(e.message);
        setLoading(false);
      }
    })();
  }, []);

  if (loading) return <LoadingScreen status={loadingStatus} />;
  if (error) return <ErrorScreen error={error} />;
  if (!data) return null;

  const tabs = [
    { key: "network", label: "Co-Author Network" },
    { key: "papers", label: "Paper Galaxy" },
    { key: "timeline", label: "Timeline" },
    { key: "institutions", label: "Institutions" },
    { key: "venues", label: "Venues" },
  ];

  return (
    <div style={{ background: COLORS.bg, minHeight: "100vh", color: COLORS.text, fontFamily: "'JetBrains Mono', 'Fira Code', monospace" }}>
      <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;500;700&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet" />

      {/* Header */}
      <header style={{ padding: "32px 40px 0", maxWidth: 1400, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 16, marginBottom: 8 }}>
          <h1 style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: 28, fontWeight: 700, margin: 0, background: `linear-gradient(135deg, ${COLORS.accent}, ${COLORS.warm})`, WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
            {data.author.name}
          </h1>
          <span style={{ fontSize: 13, color: COLORS.textMuted, letterSpacing: 1 }}>RESEARCH DASHBOARD</span>
        </div>
        <div style={{ display: "flex", gap: 32, marginBottom: 24, fontSize: 13 }}>
          <Stat label="PAPERS" value={data.author.paperCount} color={COLORS.accent} />
          <Stat label="CITATIONS" value={data.author.citationCount} color={COLORS.warm} />
          <Stat label="H-INDEX" value={data.author.hIndex} color={COLORS.gold} />
          <Stat label="CO-AUTHORS" value={data.coauthors.length} color={COLORS.green} />
        </div>

        {/* Tab bar */}
        <div style={{ display: "flex", gap: 4, borderBottom: `1px solid ${COLORS.border}` }}>
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setActiveTab(t.key)}
              style={{
                padding: "10px 20px",
                fontSize: 12,
                fontFamily: "inherit",
                letterSpacing: 0.5,
                background: activeTab === t.key ? COLORS.accentDim : "transparent",
                color: activeTab === t.key ? COLORS.accent : COLORS.textMuted,
                border: "none",
                borderBottom: activeTab === t.key ? `2px solid ${COLORS.accent}` : "2px solid transparent",
                cursor: "pointer",
                transition: "all 0.2s",
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      {/* Content */}
      <main style={{ padding: "24px 40px 60px", maxWidth: 1400, margin: "0 auto" }}>
        {activeTab === "network" && <NetworkGraph coauthors={data.coauthors} authorName={data.author.name} />}
        {activeTab === "papers" && <PaperGalaxy papers={data.papers} />}
        {activeTab === "timeline" && <TimelineView timeline={data.timeline} papers={data.papers} />}
        {activeTab === "institutions" && <InstitutionsView affiliations={data.affiliations} coauthors={data.coauthors} />}
        {activeTab === "venues" && <VenuesView venues={data.venues} />}
      </main>
    </div>
  );
}

function Stat({ label, value, color }) {
  return (
    <div>
      <span style={{ color: COLORS.textMuted, fontSize: 10, letterSpacing: 1.5 }}>{label}</span>
      <div style={{ fontSize: 22, fontWeight: 700, color, fontFamily: "'Space Grotesk', sans-serif" }}>{value}</div>
    </div>
  );
}

// ── Loading Screen ──
function LoadingScreen({ status }) {
  return (
    <div style={{ background: COLORS.bg, height: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: COLORS.text, fontFamily: "'JetBrains Mono', monospace" }}>
      <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400&display=swap" rel="stylesheet" />
      <div style={{ width: 40, height: 40, border: `3px solid ${COLORS.border}`, borderTopColor: COLORS.accent, borderRadius: "50%", animation: "spin 1s linear infinite", marginBottom: 24 }} />
      <div style={{ fontSize: 14, color: COLORS.textMuted }}>{status}</div>
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  );
}

function ErrorScreen({ error }) {
  return (
    <div style={{ background: COLORS.bg, height: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: COLORS.text, fontFamily: "'JetBrains Mono', monospace" }}>
      <div style={{ fontSize: 16, color: "#f87171", marginBottom: 12 }}>Failed to load data</div>
      <div style={{ fontSize: 13, color: COLORS.textMuted, maxWidth: 400, textAlign: "center" }}>{error}</div>
    </div>
  );
}

// ── Force-Directed Co-Author Network ──
function NetworkGraph({ coauthors, authorName }) {
  const svgRef = useRef(null);
  const containerRef = useRef(null);
  const [tooltip, setTooltip] = useState(null);

  useEffect(() => {
    if (!svgRef.current || !containerRef.current) return;
    const width = containerRef.current.clientWidth;
    const height = 600;

    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();
    svg.attr("width", width).attr("height", height);

    // Build graph: center = you, edges = coauthorships
    const top = coauthors.slice(0, 40);
    const nodes = [
      { id: "me", name: authorName, count: top.length, isMe: true },
      ...top.map((c) => ({ id: c.id, name: c.name, count: c.count, affiliation: c.affiliation })),
    ];
    const links = top.map((c) => ({ source: "me", target: c.id, value: c.count }));

    // Also link coauthors who share papers
    const paperSets = new Map();
    for (const c of top) {
      for (const p of c.papers) {
        if (!paperSets.has(p)) paperSets.set(p, []);
        paperSets.get(p).push(c.id);
      }
    }
    for (const [, ids] of paperSets) {
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          links.push({ source: ids[i], target: ids[j], value: 0.5 });
        }
      }
    }

    const simulation = d3
      .forceSimulation(nodes)
      .force("link", d3.forceLink(links).id((d) => d.id).distance((d) => (d.value > 2 ? 80 : 140)).strength((d) => Math.min(d.value * 0.15, 0.6)))
      .force("charge", d3.forceManyBody().strength(-200))
      .force("center", d3.forceCenter(width / 2, height / 2))
      .force("collision", d3.forceCollide().radius((d) => (d.isMe ? 30 : 10 + d.count * 3)));

    // Defs for glow
    const defs = svg.append("defs");
    const filter = defs.append("filter").attr("id", "glow");
    filter.append("feGaussianBlur").attr("stdDeviation", 3).attr("result", "blur");
    filter.append("feMerge").selectAll("feMergeNode").data(["blur", "SourceGraphic"]).enter().append("feMergeNode").attr("in", (d) => d);

    const g = svg.append("g");

    // Zoom
    svg.call(
      d3.zoom().scaleExtent([0.3, 4]).on("zoom", (event) => {
        g.attr("transform", event.transform);
      })
    );

    const link = g
      .selectAll("line")
      .data(links)
      .enter()
      .append("line")
      .attr("stroke", COLORS.border)
      .attr("stroke-width", (d) => Math.max(0.5, d.value * 0.6))
      .attr("stroke-opacity", 0.4);

    const node = g
      .selectAll("circle")
      .data(nodes)
      .enter()
      .append("circle")
      .attr("r", (d) => (d.isMe ? 20 : 5 + d.count * 2.5))
      .attr("fill", (d) => {
        if (d.isMe) return COLORS.accent;
        if (d.count >= 4) return COLORS.warm;
        if (d.count >= 2) return COLORS.gold;
        return COLORS.purple;
      })
      .attr("stroke", (d) => (d.isMe ? COLORS.accent : "none"))
      .attr("stroke-width", (d) => (d.isMe ? 3 : 0))
      .attr("stroke-opacity", 0.3)
      .attr("filter", (d) => (d.isMe || d.count >= 3 ? "url(#glow)" : "none"))
      .style("cursor", "pointer")
      .on("mouseenter", (event, d) => {
        const rect = containerRef.current.getBoundingClientRect();
        setTooltip({
          x: event.clientX - rect.left,
          y: event.clientY - rect.top - 10,
          name: d.name,
          count: d.count,
          affiliation: d.affiliation,
          isMe: d.isMe,
        });
      })
      .on("mouseleave", () => setTooltip(null))
      .call(d3.drag().on("start", dragstarted).on("drag", dragged).on("end", dragended));

    // Labels for high-connection nodes
    const label = g
      .selectAll("text")
      .data(nodes.filter((n) => n.isMe || n.count >= 2))
      .enter()
      .append("text")
      .text((d) => (d.isMe ? d.name : d.name.split(" ").pop()))
      .attr("font-size", (d) => (d.isMe ? 12 : 10))
      .attr("fill", COLORS.textMuted)
      .attr("text-anchor", "middle")
      .attr("dy", (d) => (d.isMe ? -28 : -(10 + d.count * 2.5 + 6)))
      .attr("font-family", "'JetBrains Mono', monospace")
      .style("pointer-events", "none");

    simulation.on("tick", () => {
      link.attr("x1", (d) => d.source.x).attr("y1", (d) => d.source.y).attr("x2", (d) => d.target.x).attr("y2", (d) => d.target.y);
      node.attr("cx", (d) => d.x).attr("cy", (d) => d.y);
      label.attr("x", (d) => d.x).attr("y", (d) => d.y);
    });

    function dragstarted(event, d) {
      if (!event.active) simulation.alphaTarget(0.3).restart();
      d.fx = d.x;
      d.fy = d.y;
    }
    function dragged(event, d) {
      d.fx = event.x;
      d.fy = event.y;
    }
    function dragended(event, d) {
      if (!event.active) simulation.alphaTarget(0);
      d.fx = null;
      d.fy = null;
    }

    return () => simulation.stop();
  }, [coauthors, authorName]);

  return (
    <div ref={containerRef} style={{ position: "relative" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <p style={{ fontSize: 13, color: COLORS.textMuted, margin: 0 }}>
          Drag nodes · Scroll to zoom · Showing top 40 co-authors
        </p>
        <div style={{ display: "flex", gap: 16, fontSize: 11 }}>
          <LegendDot color={COLORS.accent} label="You" />
          <LegendDot color={COLORS.warm} label="4+ papers" />
          <LegendDot color={COLORS.gold} label="2-3 papers" />
          <LegendDot color={COLORS.purple} label="1 paper" />
        </div>
      </div>
      <div style={{ background: COLORS.surface, borderRadius: 12, border: `1px solid ${COLORS.border}`, overflow: "hidden" }}>
        <svg ref={svgRef} />
      </div>
      {tooltip && (
        <div
          style={{
            position: "absolute",
            left: tooltip.x,
            top: tooltip.y,
            transform: "translate(-50%, -100%)",
            background: "#1e293b",
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            padding: "10px 14px",
            fontSize: 12,
            pointerEvents: "none",
            zIndex: 10,
            whiteSpace: "nowrap",
          }}
        >
          <div style={{ fontWeight: 600, color: COLORS.text }}>{tooltip.name}</div>
          {!tooltip.isMe && (
            <>
              <div style={{ color: COLORS.textMuted, marginTop: 2 }}>{tooltip.count} shared paper{tooltip.count > 1 ? "s" : ""}</div>
              {tooltip.affiliation && <div style={{ color: COLORS.accent, marginTop: 2 }}>{tooltip.affiliation}</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ── Paper Galaxy (force-directed) ──
function PaperGalaxy({ papers }) {
  const svgRef = useRef(null);
  const containerRef = useRef(null);
  const [tooltip, setTooltip] = useState(null);

  useEffect(() => {
    if (!svgRef.current || !containerRef.current) return;
    const width = containerRef.current.clientWidth;
    const height = 600;

    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();
    svg.attr("width", width).attr("height", height);

    const maxCit = Math.max(...papers.map((p) => p.citations), 1);
    const radiusScale = d3.scaleSqrt().domain([0, maxCit]).range([4, 30]);

    const nodes = papers.map((p) => ({
      ...p,
      r: radiusScale(p.citations),
    }));

    const yearColor = d3.scaleSequential(d3.interpolateCool).domain([
      Math.min(...papers.map((p) => p.year)),
      Math.max(...papers.map((p) => p.year)),
    ]);

    const simulation = d3
      .forceSimulation(nodes)
      .force("charge", d3.forceManyBody().strength(-30))
      .force("center", d3.forceCenter(width / 2, height / 2))
      .force("collision", d3.forceCollide().radius((d) => d.r + 3))
      .force("x", d3.forceX((d) => {
        const yearRange = Math.max(...papers.map((p) => p.year)) - Math.min(...papers.map((p) => p.year)) || 1;
        return ((d.year - Math.min(...papers.map((p) => p.year))) / yearRange) * (width - 200) + 100;
      }).strength(0.3))
      .force("y", d3.forceY(height / 2).strength(0.1));

    const defs = svg.append("defs");
    const filter = defs.append("filter").attr("id", "glow2");
    filter.append("feGaussianBlur").attr("stdDeviation", 4).attr("result", "blur");
    filter.append("feMerge").selectAll("feMergeNode").data(["blur", "SourceGraphic"]).enter().append("feMergeNode").attr("in", (d) => d);

    const g = svg.append("g");
    svg.call(d3.zoom().scaleExtent([0.3, 4]).on("zoom", (event) => g.attr("transform", event.transform)));

    const node = g
      .selectAll("circle")
      .data(nodes)
      .enter()
      .append("circle")
      .attr("r", (d) => d.r)
      .attr("fill", (d) => yearColor(d.year))
      .attr("fill-opacity", 0.8)
      .attr("stroke", (d) => (d.citations > 10 ? COLORS.gold : "none"))
      .attr("stroke-width", 1.5)
      .attr("filter", (d) => (d.citations > 10 ? "url(#glow2)" : "none"))
      .style("cursor", "pointer")
      .on("mouseenter", (event, d) => {
        const rect = containerRef.current.getBoundingClientRect();
        setTooltip({ x: event.clientX - rect.left, y: event.clientY - rect.top - 10, paper: d });
      })
      .on("mouseleave", () => setTooltip(null))
      .on("click", (event, d) => {
        if (d.url) window.open(d.url, "_blank");
      });

    // Year labels along bottom
    const years = [...new Set(papers.map((p) => p.year))].sort();
    const yearRange = years[years.length - 1] - years[0] || 1;
    g.selectAll(".year-label")
      .data(years)
      .enter()
      .append("text")
      .text((d) => d)
      .attr("x", (d) => ((d - years[0]) / yearRange) * (width - 200) + 100)
      .attr("y", height - 20)
      .attr("text-anchor", "middle")
      .attr("fill", COLORS.textMuted)
      .attr("font-size", 11)
      .attr("font-family", "'JetBrains Mono', monospace")
      .attr("opacity", 0.6);

    simulation.on("tick", () => {
      node.attr("cx", (d) => d.x).attr("cy", (d) => d.y);
    });

    return () => simulation.stop();
  }, [papers]);

  return (
    <div ref={containerRef} style={{ position: "relative" }}>
      <p style={{ fontSize: 13, color: COLORS.textMuted, marginBottom: 16 }}>
        Each bubble is a paper · Size = citations · Color = year · Click to open · Scroll to zoom
      </p>
      <div style={{ background: COLORS.surface, borderRadius: 12, border: `1px solid ${COLORS.border}`, overflow: "hidden" }}>
        <svg ref={svgRef} />
      </div>
      {tooltip && tooltip.paper && (
        <div
          style={{
            position: "absolute",
            left: Math.min(tooltip.x, (containerRef.current?.clientWidth || 500) - 250),
            top: tooltip.y,
            transform: "translate(-50%, -100%)",
            background: "#1e293b",
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            padding: "12px 16px",
            fontSize: 12,
            pointerEvents: "none",
            zIndex: 10,
            maxWidth: 300,
          }}
        >
          <div style={{ fontWeight: 600, color: COLORS.text, marginBottom: 4, lineHeight: 1.4 }}>{tooltip.paper.title}</div>
          <div style={{ color: COLORS.accent }}>{tooltip.paper.venue} · {tooltip.paper.year}</div>
          <div style={{ color: COLORS.gold, marginTop: 4 }}>{tooltip.paper.citations} citations{tooltip.paper.influential > 0 ? ` · ${tooltip.paper.influential} influential` : ""}</div>
          <div style={{ color: COLORS.textMuted, marginTop: 4, fontSize: 11 }}>{tooltip.paper.authors.slice(0, 4).join(", ")}{tooltip.paper.authors.length > 4 ? "..." : ""}</div>
        </div>
      )}
    </div>
  );
}

// ── Timeline ──
function TimelineView({ timeline, papers }) {
  const cumulativeCitations = timeline.reduce((acc, item) => {
    const prev = acc.length > 0 ? acc[acc.length - 1].cumCitations : 0;
    acc.push({ ...item, cumCitations: prev + item.citations });
    return acc;
  }, []);

  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24 }}>
        <Panel title="Papers per Year">
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={timeline}>
              <CartesianGrid strokeDasharray="3 3" stroke={COLORS.border} />
              <XAxis dataKey="year" stroke={COLORS.textMuted} fontSize={11} fontFamily="'JetBrains Mono', monospace" />
              <YAxis stroke={COLORS.textMuted} fontSize={11} fontFamily="'JetBrains Mono', monospace" />
              <Tooltip contentStyle={{ background: "#1e293b", border: `1px solid ${COLORS.border}`, borderRadius: 8, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }} />
              <Bar dataKey="papers" fill={COLORS.accent} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Cumulative Citations">
          <ResponsiveContainer width="100%" height={300}>
            <LineChart data={cumulativeCitations}>
              <CartesianGrid strokeDasharray="3 3" stroke={COLORS.border} />
              <XAxis dataKey="year" stroke={COLORS.textMuted} fontSize={11} fontFamily="'JetBrains Mono', monospace" />
              <YAxis stroke={COLORS.textMuted} fontSize={11} fontFamily="'JetBrains Mono', monospace" />
              <Tooltip contentStyle={{ background: "#1e293b", border: `1px solid ${COLORS.border}`, borderRadius: 8, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }} />
              <Line type="monotone" dataKey="cumCitations" stroke={COLORS.warm} strokeWidth={2.5} dot={{ fill: COLORS.warm, r: 4 }} name="Total Citations" />
            </LineChart>
          </ResponsiveContainer>
        </Panel>
      </div>

      <Panel title="Top Cited Papers" style={{ marginTop: 24 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {papers.slice(0, 8).map((p, i) => (
            <a
              key={i}
              href={p.url}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 16,
                padding: "12px 16px",
                background: COLORS.bg,
                borderRadius: 8,
                textDecoration: "none",
                transition: "background 0.2s",
                cursor: "pointer",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = COLORS.surfaceHover)}
              onMouseLeave={(e) => (e.currentTarget.style.background = COLORS.bg)}
            >
              <div style={{ minWidth: 50, textAlign: "right", fontWeight: 700, color: COLORS.gold, fontSize: 18, fontFamily: "'Space Grotesk', sans-serif" }}>
                {p.citations}
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ color: COLORS.text, fontSize: 13, lineHeight: 1.4 }}>{p.title}</div>
                <div style={{ color: COLORS.textMuted, fontSize: 11, marginTop: 2 }}>{p.venue} · {p.year}</div>
              </div>
            </a>
          ))}
        </div>
      </Panel>
    </div>
  );
}

// ── Institutions ──
function InstitutionsView({ affiliations, coauthors }) {
  const maxCount = affiliations.length > 0 ? affiliations[0].count : 1;

  return (
    <div>
      <Panel title="Collaborator Institutions">
        <p style={{ fontSize: 12, color: COLORS.textMuted, marginTop: 0, marginBottom: 20 }}>
          Based on affiliations of your top co-authors on Semantic Scholar
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {affiliations.map((a, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 16 }}>
              <div style={{ minWidth: 200, fontSize: 13, color: COLORS.text, textAlign: "right" }}>
                {a.name}
              </div>
              <div style={{ flex: 1, height: 28, background: COLORS.bg, borderRadius: 6, overflow: "hidden", position: "relative" }}>
                <div
                  style={{
                    height: "100%",
                    width: `${(a.count / maxCount) * 100}%`,
                    background: `linear-gradient(90deg, ${COLORS.chartColors[i % COLORS.chartColors.length]}88, ${COLORS.chartColors[i % COLORS.chartColors.length]})`,
                    borderRadius: 6,
                    transition: "width 0.6s ease",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "flex-end",
                    paddingRight: 10,
                  }}
                >
                  <span style={{ fontSize: 11, fontWeight: 600, color: COLORS.bg }}>{a.count}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
        {affiliations.length === 0 && (
          <div style={{ color: COLORS.textMuted, fontSize: 13, textAlign: "center", padding: 40 }}>
            No affiliation data available from Semantic Scholar for your co-authors.
          </div>
        )}
      </Panel>

      <Panel title="Top Collaborators" style={{ marginTop: 24 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
          {coauthors.slice(0, 20).map((c, i) => (
            <div
              key={i}
              style={{
                padding: "14px 16px",
                background: COLORS.bg,
                borderRadius: 8,
                borderLeft: `3px solid ${COLORS.chartColors[i % COLORS.chartColors.length]}`,
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 13, color: COLORS.text }}>{c.name}</div>
              <div style={{ fontSize: 11, color: COLORS.accent, marginTop: 2 }}>{c.affiliation || "—"}</div>
              <div style={{ fontSize: 11, color: COLORS.textMuted, marginTop: 4 }}>{c.count} shared paper{c.count > 1 ? "s" : ""}</div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

// ── Venues ──
function VenuesView({ venues }) {
  return (
    <Panel title="Publication Venues">
      <ResponsiveContainer width="100%" height={400}>
        <BarChart data={venues} layout="vertical" margin={{ left: 120, right: 30 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={COLORS.border} horizontal={false} />
          <XAxis type="number" stroke={COLORS.textMuted} fontSize={11} fontFamily="'JetBrains Mono', monospace" />
          <YAxis type="category" dataKey="name" stroke={COLORS.textMuted} fontSize={11} fontFamily="'JetBrains Mono', monospace" width={110} />
          <Tooltip contentStyle={{ background: "#1e293b", border: `1px solid ${COLORS.border}`, borderRadius: 8, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }} />
          <Bar dataKey="count" radius={[0, 4, 4, 0]}>
            {venues.map((_, i) => (
              <Cell key={i} fill={COLORS.chartColors[i % COLORS.chartColors.length]} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </Panel>
  );
}

// ── Shared Panel Component ──
function Panel({ title, children, style = {} }) {
  return (
    <div style={{ background: COLORS.surface, borderRadius: 12, border: `1px solid ${COLORS.border}`, padding: 24, ...style }}>
      <h3 style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: 16, fontWeight: 600, marginTop: 0, marginBottom: 16, color: COLORS.text }}>
        {title}
      </h3>
      {children}
    </div>
  );
}

function LegendDot({ color, label }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <div style={{ width: 8, height: 8, borderRadius: "50%", background: color }} />
      <span style={{ color: COLORS.textMuted }}>{label}</span>
    </div>
  );
}
