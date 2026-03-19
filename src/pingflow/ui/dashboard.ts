/**
 * Ping Flow — Bento Command Center UI
 *
 * React + Tailwind CSS + Lucide Icons
 * Desktop: 3-column Bento Grid with Glassmorphism
 * Mobile: Stacked cards with Fixed Bottom Navigation Bar
 *
 * Theme: slate (#0F172A) / emerald (#10B981)
 *
 * This file serves a single-page HTML application that can be embedded
 * or served directly by the Hono API server.
 *
 * @module pingflow/ui/dashboard
 */

/**
 * Generate the full Bento Command Center dashboard HTML.
 * Served at GET /dashboard
 */
export function generateDashboardHTML(apiBaseUrl: string = "/api"): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Ping Flow — Command Center</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link rel="stylesheet" href="https://unpkg.com/lucide-static@latest/font/lucide.min.css" />
  <script>
    tailwind.config = {
      darkMode: 'class',
      theme: {
        extend: {
          colors: {
            slate: {
              900: '#0F172A',
              800: '#1E293B',
              700: '#334155',
              600: '#475569',
            },
            emerald: {
              500: '#10B981',
              400: '#34D399',
              600: '#059669',
            },
          },
        },
      },
    };
  </script>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');
    body { font-family: 'Inter', sans-serif; }

    /* Glassmorphism card */
    .glass {
      background: rgba(30, 41, 59, 0.6);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .glass:hover {
      border-color: rgba(16, 185, 129, 0.3);
      box-shadow: 0 0 20px rgba(16, 185, 129, 0.1);
    }

    /* Live pulse animation */
    @keyframes pulse-dot {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.3; }
    }
    .pulse-dot { animation: pulse-dot 2s ease-in-out infinite; }

    /* Credit gauge animation */
    @keyframes gauge-fill {
      from { width: 0%; }
    }
    .gauge-fill { animation: gauge-fill 1s ease-out; }

    /* Scrollbar styling */
    .activity-log::-webkit-scrollbar { width: 4px; }
    .activity-log::-webkit-scrollbar-thumb { background: #334155; border-radius: 2px; }
    .activity-log::-webkit-scrollbar-track { background: transparent; }

    /* Bottom nav (mobile) */
    @media (max-width: 767px) {
      .bottom-nav { display: flex !important; }
      .desktop-sidebar { display: none !important; }
    }
    @media (min-width: 768px) {
      .bottom-nav { display: none !important; }
    }
  </style>
</head>
<body class="bg-slate-900 text-white min-h-screen">
  <div id="app">
    <!-- Desktop Layout: 3-column Bento Grid -->
    <div class="hidden md:grid md:grid-cols-12 gap-4 p-4 max-w-[1600px] mx-auto min-h-screen">

      <!-- Column 1: Navigation + Profile (span 2) -->
      <div class="col-span-2 space-y-4 desktop-sidebar">
        <!-- Logo -->
        <div class="glass rounded-2xl p-4">
          <div class="flex items-center gap-2">
            <div class="w-8 h-8 bg-emerald-500 rounded-lg flex items-center justify-center text-sm font-bold">PF</div>
            <div>
              <h1 class="font-semibold text-sm">Ping Flow</h1>
              <p class="text-xs text-slate-400">Command Center</p>
            </div>
          </div>
        </div>

        <!-- Navigation -->
        <nav class="glass rounded-2xl p-3 space-y-1">
          <a href="#" class="flex items-center gap-3 px-3 py-2.5 rounded-lg bg-emerald-500/10 text-emerald-400 text-sm font-medium" data-tab="home">
            <span class="text-base">🏠</span> Home
          </a>
          <a href="#" class="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/5 text-slate-300 text-sm" data-tab="signals">
            <span class="text-base">📡</span> Signals
          </a>
          <a href="#" class="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/5 text-slate-300 text-sm" data-tab="rules">
            <span class="text-base">⚙️</span> Rules
          </a>
          <a href="#" class="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/5 text-slate-300 text-sm" data-tab="upgrade">
            <span class="text-base">⭐</span> Upgrade
          </a>
        </nav>

        <!-- Credit Gauge Card -->
        <div class="glass rounded-2xl p-4" id="credit-card">
          <h3 class="text-xs font-medium text-slate-400 uppercase tracking-wider mb-3">Credits</h3>
          <div class="relative h-2 bg-slate-700 rounded-full overflow-hidden mb-2">
            <div id="credit-gauge" class="absolute inset-y-0 left-0 bg-emerald-500 rounded-full gauge-fill transition-all" style="width:0%"></div>
          </div>
          <div class="flex justify-between text-xs">
            <span id="credits-used" class="text-slate-400">0 used</span>
            <span id="credits-total" class="text-emerald-400 font-medium">30 total</span>
          </div>
          <p id="credits-reset" class="text-xs text-slate-500 mt-1">Resets in -- days</p>
        </div>
      </div>

      <!-- Column 2: Main Content (span 7) -->
      <div class="col-span-7 space-y-4">
        <!-- Top Lead Card -->
        <div class="glass rounded-2xl p-6" id="top-lead-card">
          <div class="flex items-center justify-between mb-4">
            <h2 class="font-semibold text-lg">🎯 Top Lead</h2>
            <span id="top-lead-score" class="bg-emerald-500/20 text-emerald-400 px-3 py-1 rounded-full text-sm font-medium">--/100</span>
          </div>
          <div id="top-lead-content">
            <p class="text-slate-400 text-sm">Loading...</p>
          </div>
          <div class="mt-4 flex gap-3">
            <button id="btn-go" class="flex-1 bg-emerald-500 hover:bg-emerald-600 text-white font-medium py-2.5 px-4 rounded-xl transition-all flex items-center justify-center gap-2">
              🚀 GO — Open Telegram
            </button>
            <button id="btn-skip" class="bg-slate-700 hover:bg-slate-600 text-slate-300 font-medium py-2.5 px-4 rounded-xl transition-all">
              ⏭️ Skip
            </button>
          </div>
        </div>

        <!-- Lead Pipeline Table -->
        <div class="glass rounded-2xl p-6">
          <div class="flex items-center justify-between mb-4">
            <h2 class="font-semibold">📊 Lead Pipeline</h2>
            <div class="flex gap-2">
              <button class="text-xs bg-slate-700 px-3 py-1.5 rounded-lg hover:bg-slate-600 text-slate-300" data-filter="all">All</button>
              <button class="text-xs bg-emerald-500/20 text-emerald-400 px-3 py-1.5 rounded-lg" data-filter="new">New</button>
              <button class="text-xs bg-slate-700 px-3 py-1.5 rounded-lg hover:bg-slate-600 text-slate-300" data-filter="contacted">Contacted</button>
            </div>
          </div>
          <div id="lead-pipeline" class="space-y-2">
            <div class="text-slate-500 text-sm text-center py-8">Loading leads...</div>
          </div>
        </div>
      </div>

      <!-- Column 3: Activity + Stats (span 3) -->
      <div class="col-span-3 space-y-4">
        <!-- Live Pulse Activity Log -->
        <div class="glass rounded-2xl p-4">
          <div class="flex items-center gap-2 mb-3">
            <div class="w-2 h-2 bg-emerald-500 rounded-full pulse-dot"></div>
            <h3 class="text-sm font-medium">Live Activity</h3>
          </div>
          <div id="activity-log" class="activity-log space-y-2 max-h-[300px] overflow-y-auto">
            <div class="text-xs text-slate-500 py-4 text-center">Waiting for signals...</div>
          </div>
        </div>

        <!-- Quick Stats -->
        <div class="glass rounded-2xl p-4">
          <h3 class="text-sm font-medium mb-3">📈 This Month</h3>
          <div class="grid grid-cols-2 gap-3">
            <div class="bg-slate-800/50 rounded-xl p-3 text-center">
              <div id="stat-leads" class="text-2xl font-bold text-emerald-400">--</div>
              <div class="text-xs text-slate-400">Leads Found</div>
            </div>
            <div class="bg-slate-800/50 rounded-xl p-3 text-center">
              <div id="stat-contacted" class="text-2xl font-bold text-blue-400">--</div>
              <div class="text-xs text-slate-400">Contacted</div>
            </div>
            <div class="bg-slate-800/50 rounded-xl p-3 text-center">
              <div id="stat-qualified" class="text-2xl font-bold text-yellow-400">--</div>
              <div class="text-xs text-slate-400">Qualified</div>
            </div>
            <div class="bg-slate-800/50 rounded-xl p-3 text-center">
              <div id="stat-scans" class="text-2xl font-bold text-purple-400">--</div>
              <div class="text-xs text-slate-400">Scans</div>
            </div>
          </div>
        </div>

        <!-- Tier Badge -->
        <div class="glass rounded-2xl p-4" id="tier-card">
          <div class="flex items-center justify-between">
            <div>
              <span id="tier-badge" class="text-xs font-medium bg-slate-700 text-slate-300 px-2 py-1 rounded-full">FREE</span>
              <p class="text-xs text-slate-500 mt-2">Upgrade for 20x more credits</p>
            </div>
            <button class="bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium py-2 px-3 rounded-lg transition-all">
              Upgrade
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Mobile Layout: Stacked Cards -->
    <div class="md:hidden p-4 pb-24 space-y-4">
      <!-- Mobile Header -->
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <div class="w-8 h-8 bg-emerald-500 rounded-lg flex items-center justify-center text-sm font-bold">PF</div>
          <h1 class="font-semibold">Ping Flow</h1>
        </div>
        <span id="mobile-tier" class="text-xs bg-slate-800 px-2 py-1 rounded-full text-slate-400">FREE</span>
      </div>

      <!-- Mobile Credit Gauge -->
      <div class="glass rounded-2xl p-4">
        <div class="flex items-center justify-between mb-2">
          <span class="text-xs text-slate-400">Credits</span>
          <span id="mobile-credits" class="text-xs text-emerald-400">--/30</span>
        </div>
        <div class="h-1.5 bg-slate-700 rounded-full overflow-hidden">
          <div id="mobile-gauge" class="h-full bg-emerald-500 rounded-full gauge-fill" style="width:0%"></div>
        </div>
      </div>

      <!-- Mobile Top Lead -->
      <div class="glass rounded-2xl p-4" id="mobile-top-lead">
        <div class="flex items-center justify-between mb-3">
          <h2 class="font-semibold">🎯 Top Lead</h2>
          <span id="mobile-lead-score" class="bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded-full text-xs">--/100</span>
        </div>
        <div id="mobile-lead-content">
          <p class="text-slate-400 text-sm">Loading...</p>
        </div>
        <button id="mobile-btn-go" class="w-full mt-3 bg-emerald-500 hover:bg-emerald-600 text-white font-medium py-2.5 rounded-xl flex items-center justify-center gap-2">
          🚀 GO — Open Telegram
        </button>
      </div>

      <!-- Mobile Lead Pipeline (condensed) -->
      <div class="glass rounded-2xl p-4">
        <h2 class="font-semibold mb-3">📊 Pipeline</h2>
        <div id="mobile-pipeline" class="space-y-2">
          <div class="text-slate-500 text-sm text-center py-4">Loading...</div>
        </div>
      </div>

      <!-- Mobile Activity -->
      <div class="glass rounded-2xl p-4">
        <div class="flex items-center gap-2 mb-3">
          <div class="w-2 h-2 bg-emerald-500 rounded-full pulse-dot"></div>
          <h3 class="text-sm font-medium">Activity</h3>
        </div>
        <div id="mobile-activity" class="space-y-2 max-h-[200px] overflow-y-auto">
          <div class="text-xs text-slate-500 py-4 text-center">Waiting...</div>
        </div>
      </div>
    </div>

    <!-- Mobile Bottom Navigation Bar (Thumb Zone) -->
    <nav class="bottom-nav fixed bottom-0 left-0 right-0 bg-slate-900/95 backdrop-blur-lg border-t border-slate-800 px-4 py-2 justify-around z-50 hidden">
      <a href="#" class="flex flex-col items-center py-1 text-emerald-400" data-mobile-tab="home">
        <span class="text-lg">🏠</span>
        <span class="text-[10px] mt-0.5">Home</span>
      </a>
      <a href="#" class="flex flex-col items-center py-1 text-slate-400" data-mobile-tab="signals">
        <span class="text-lg">📡</span>
        <span class="text-[10px] mt-0.5">Signals</span>
      </a>
      <a href="#" class="flex flex-col items-center py-1 text-slate-400" data-mobile-tab="rules">
        <span class="text-lg">⚙️</span>
        <span class="text-[10px] mt-0.5">Rules</span>
      </a>
      <a href="#" class="flex flex-col items-center py-1 text-slate-400" data-mobile-tab="upgrade">
        <span class="text-lg">⭐</span>
        <span class="text-[10px] mt-0.5">Upgrade</span>
      </a>
    </nav>
  </div>

  <script>
    const API = '${apiBaseUrl}';
    const TOKEN = localStorage.getItem('pf_token') || '';

    async function apiFetch(path, opts = {}) {
      try {
        const res = await fetch(API + path, {
          ...opts,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + TOKEN,
            ...opts.headers,
          },
        });
        if (!res.ok) throw new Error('API ' + res.status);
        return res.json();
      } catch (e) {
        console.warn('API error:', e.message);
        return null;
      }
    }

    // Load dashboard data
    async function loadDashboard() {
      const [me, leads, signals, credits] = await Promise.all([
        apiFetch('/me'),
        apiFetch('/leads?limit=10'),
        apiFetch('/signals?limit=10'),
        apiFetch('/credits'),
      ]);

      if (credits?.credits) renderCredits(credits.credits);
      if (leads?.leads) renderLeads(leads.leads, leads.total);
      if (signals?.signals) renderActivity(signals.signals);
      if (me?.user) renderProfile(me.user);
    }

    function renderCredits(c) {
      const used = c.monthlyQuota - c.balance;
      const pct = Math.round((used / Math.max(c.monthlyQuota, 1)) * 100);

      // Desktop
      const gauge = document.getElementById('credit-gauge');
      if (gauge) gauge.style.width = pct + '%';
      const usedEl = document.getElementById('credits-used');
      if (usedEl) usedEl.textContent = used + ' used';
      const totalEl = document.getElementById('credits-total');
      if (totalEl) totalEl.textContent = c.balance + '/' + c.monthlyQuota;
      const resetEl = document.getElementById('credits-reset');
      if (resetEl) resetEl.textContent = 'Resets in ' + (c.daysRemaining ?? 30) + ' days';

      // Mobile
      const mobileGauge = document.getElementById('mobile-gauge');
      if (mobileGauge) mobileGauge.style.width = pct + '%';
      const mobileCredits = document.getElementById('mobile-credits');
      if (mobileCredits) mobileCredits.textContent = c.balance + '/' + c.monthlyQuota;
    }

    function renderLeads(leads, total) {
      const statusIcons = { new: '🆕', contacted: '📞', qualified: '⭐', proposal_sent: '📧' };

      // Set stats
      const newCount = leads.filter(l => l.status === 'new').length;
      const contactedCount = leads.filter(l => l.status === 'contacted').length;
      const qualifiedCount = leads.filter(l => l.status === 'qualified').length;
      document.getElementById('stat-leads')?.replaceChildren(document.createTextNode(String(total)));
      document.getElementById('stat-contacted')?.replaceChildren(document.createTextNode(String(contactedCount)));
      document.getElementById('stat-qualified')?.replaceChildren(document.createTextNode(String(qualifiedCount)));

      // Top Lead
      const topLead = leads[0];
      if (topLead) {
        document.getElementById('top-lead-score').textContent = (topLead.score ?? 0) + '/100';
        document.getElementById('top-lead-content').innerHTML =
          '<p class="font-medium">' + esc(topLead.contactName) + '</p>' +
          '<p class="text-sm text-slate-400">' + esc(topLead.contactCompany || 'Unknown company') + '</p>' +
          '<p class="text-sm text-slate-300 mt-2">' + esc(topLead.summary || '') + '</p>';

        // Mobile
        document.getElementById('mobile-lead-score').textContent = (topLead.score ?? 0) + '/100';
        document.getElementById('mobile-lead-content').innerHTML =
          '<p class="font-medium text-sm">' + esc(topLead.contactName) + '</p>' +
          '<p class="text-xs text-slate-400">' + esc(topLead.contactCompany || '') + ' &middot; ' + esc(topLead.summary || '') + '</p>';
      }

      // Pipeline
      const pipelineHtml = leads.map(l => {
        const icon = statusIcons[l.status] || '📋';
        const scoreColor = l.score >= 80 ? 'text-red-400' : l.score >= 60 ? 'text-yellow-400' : 'text-slate-400';
        return '<div class="flex items-center justify-between py-2 px-3 rounded-lg hover:bg-white/5">' +
          '<div class="flex items-center gap-3">' +
          '<span>' + icon + '</span>' +
          '<div>' +
          '<p class="text-sm font-medium">' + esc(l.contactName) + '</p>' +
          '<p class="text-xs text-slate-400">' + esc(l.contactCompany || '') + '</p>' +
          '</div></div>' +
          '<span class="text-sm font-medium ' + scoreColor + '">' + (l.score ?? 0) + '</span>' +
          '</div>';
      }).join('');

      document.getElementById('lead-pipeline').innerHTML = pipelineHtml || '<p class="text-sm text-slate-500 text-center py-8">No leads yet</p>';
      document.getElementById('mobile-pipeline').innerHTML = pipelineHtml || '<p class="text-sm text-slate-500 text-center py-4">No leads yet</p>';
    }

    function renderActivity(signals) {
      const html = signals.map(s => {
        const time = new Date(s.detectedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
        const sourceEmoji = { linkedin: '💼', reddit: '🤖', twitter: '🐦', hackernews: '🟠', mock: '🧪' }[s.source] || '🌐';
        return '<div class="flex items-start gap-2 text-xs py-1">' +
          '<span class="text-slate-600 whitespace-nowrap">' + time + '</span>' +
          '<span>' + sourceEmoji + '</span>' +
          '<span class="text-slate-300">' + esc(s.contactName) + ' (' + (s.score ?? 0) + ')</span>' +
          '</div>';
      }).join('');

      document.getElementById('activity-log').innerHTML = html || '<div class="text-xs text-slate-500 py-4 text-center">No activity yet</div>';
      document.getElementById('mobile-activity').innerHTML = html || '<div class="text-xs text-slate-500 py-4 text-center">No activity</div>';
    }

    function renderProfile(user) {
      const tierMap = { free: 'FREE', pro: 'PRO ⭐', team: 'TEAM 🏢', enterprise: 'ENT 🏰' };
      const badge = tierMap[user.tier] || 'FREE';
      const tierBadge = document.getElementById('tier-badge');
      if (tierBadge) {
        tierBadge.textContent = badge;
        if (user.tier !== 'free') {
          tierBadge.className = 'text-xs font-medium bg-emerald-500/20 text-emerald-400 px-2 py-1 rounded-full';
        }
      }
      const mobileTier = document.getElementById('mobile-tier');
      if (mobileTier) {
        mobileTier.textContent = badge;
        if (user.tier !== 'free') {
          mobileTier.className = 'text-xs bg-emerald-500/20 text-emerald-400 px-2 py-1 rounded-full';
        }
      }
    }

    function esc(s) { return (s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":"&#39;"}[c])); }

    // Initialize
    loadDashboard().catch(console.error);
    // Refresh every 30 seconds
    setInterval(() => loadDashboard().catch(console.error), 30000);
  </script>
</body>
</html>`;
}
