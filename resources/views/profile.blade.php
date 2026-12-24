@extends('layouts.app')
@section('title', $pilot->name.' · NQ Chopper')
@section('meta_title', $pilot->name.' · NQ Chopper pilot')
@section('meta_description', $stats['games']
    ? $pilot->name.' has flown '.number_format($stats['games']).' '.Str::plural('mission', $stats['games']).' in NQ Chopper: best score '.number_format($stats['best']).', wave '.$stats['topWave'].($stats['rank'] ? ', ranked #'.$stats['rank'].' all-time' : '').'. Think you can beat it? Play free in your browser.'
    : $pilot->name.' flies with NQ Chopper. Rescue hostages, build an army and climb the leaderboard. Play free in your browser.')

@section('content')
<section class="hero compact">
    <h1>{{ $pilot->name }}</h1>
    <p class="tagline">Pilot since {{ $pilot->created_at->format('j M Y') }}</p>
    <div class="cta">
        @if (auth()->id() === $pilot->id)
            <a href="{{ route('game') }}" class="btn btn-play">&#9654; Beat your best</a>
        @else
            <a href="{{ route('game') }}" class="btn btn-play">&#9654; {{ $stats['best'] ? 'Beat '.number_format($stats['best']) : 'Play now' }}</a>
            @auth
                <form method="POST" action="{{ route('matches.challenge', $pilot) }}" class="inline-form">
                    @csrf
                    <button type="submit" class="btn btn-ghost">&#9876; Challenge to a duel</button>
                </form>
            @endauth
        @endif
        <button type="button" class="btn btn-ghost" id="shareProfile" data-url="{{ route('profile', $pilot) }}"
            data-text="{{ auth()->id() === $pilot->id ? 'My NQ Chopper pilot record'.($stats['best'] ? ': best '.number_format($stats['best']).'. Can you beat it?' : '') : $pilot->name.' on NQ Chopper' }}">Share profile</button>
    </div>
    <p class="muted small" id="shareProfileMsg" aria-live="polite"></p>
</section>
<script>
document.getElementById('shareProfile').addEventListener('click', function () {
    var b = this, msg = document.getElementById('shareProfileMsg'), url = b.dataset.url, text = b.dataset.text;
    if (navigator.share) { navigator.share({ title: 'NQ Chopper', text: text, url: url }).catch(function () {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { msg.textContent = 'Profile link copied.'; }, function () { msg.textContent = url; });
    else msg.textContent = url;
});
</script>

<section class="stats">
    <div class="stat"><span class="num">{{ number_format($stats['best']) }}</span><span class="lbl">Best score</span></div>
    <div class="stat"><span class="num">{{ $stats['rank'] ? '#'.$stats['rank'] : '—' }}</span><span class="lbl">All-time rank</span></div>
    <div class="stat"><span class="num">{{ number_format($stats['average']) }}</span><span class="lbl">Average score</span></div>
    <div class="stat"><span class="num">{{ $stats['topWave'] }}</span><span class="lbl">Highest wave</span></div>
    <div class="stat"><span class="num">{{ number_format($stats['rescued']) }}</span><span class="lbl">Hostages rescued</span></div>
    <div class="stat"><span class="num">{{ $stats['games'] }}</span><span class="lbl">Solo runs</span></div>
    <div class="stat"><span class="num">{{ number_format($stats['dailyBest']) }}</span><span class="lbl">Today's daily</span></div>
    <div class="stat"><span class="num">{{ $stats['dailies'] }}</span><span class="lbl">Daily challenges flown</span></div>
    <div class="stat"><span class="num">{{ $stats['wins'] }} / {{ $stats['matches'] }}</span><span class="lbl">Duels won</span></div>
</section>

@if ($trend->count() >= 2)
    @php
        $peak = max(1, $trend->max());
        $last = $trend->count() - 1;
        $points = $trend->map(fn ($v, $i) => round(100 * $i / $last, 2).','.round(38 - 36 * $v / $peak, 2))->implode(' ');
    @endphp
    <section class="leaderboard">
        <h2>Score trend <span class="muted">last {{ $trend->count() }} solo runs</span></h2>
        <svg class="trend" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Solo scores over the last {{ $trend->count() }} runs, latest {{ number_format($trend->last()) }}, best {{ number_format($trend->max()) }}">
            <polyline points="{{ $points }}" fill="none" stroke="#ff0" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
        </svg>
        <p class="muted">Latest {{ number_format($trend->last()) }} &middot; Best of these {{ number_format($trend->max()) }}</p>
    </section>
@endif

<section class="leaderboard">
    <h2>Achievements <span class="muted">{{ collect($badges)->where('earned', true)->count() }} / {{ count($badges) }}</span></h2>
    <div class="badges">
        @foreach ($badges as $b)
            <div class="badge {{ $b['earned'] ? 'earned' : '' }}" title="{{ $b['desc'] }}">
                <span class="badge-icon">{{ $b['icon'] }}</span>
                <span class="badge-name">{{ $b['name'] }}</span>
                <span class="badge-desc">{{ $b['desc'] }}</span>
            </div>
        @endforeach
    </div>
</section>

<section class="leaderboard">
    <h2>Recent runs</h2>
    @if ($recent->isEmpty())
        <p class="muted">No runs recorded yet.</p>
    @else
        <table>
            <thead><tr><th>When</th><th>Mode</th><th>Score</th><th>Wave</th><th>Rescued</th></tr></thead>
            <tbody>
            @foreach ($recent as $r)
                <tr><td>{{ $r->created_at->diffForHumans() }}</td><td>{{ $r->mode === 'daily' ? 'Daily '.$r->day?->format('M j') : 'Solo' }}</td><td>{{ number_format($r->score) }}</td><td>{{ $r->wave }}</td><td>{{ $r->rescued }}</td></tr>
            @endforeach
            </tbody>
        </table>
    @endif
</section>

<section class="leaderboard">
    <h2>Recent duels</h2>
    @if ($matches->isEmpty())
        <p class="muted">No online matches finished yet.</p>
    @else
        <table>
            <thead><tr><th>When</th><th>Opponent</th><th>Score</th><th>Result</th></tr></thead>
            <tbody>
            @foreach ($matches as $m)
                @php $opp = $m->host_user_id === $pilot->id ? $m->guest : $m->host; $mine = $m->host_user_id === $pilot->id ? $m->host_score : $m->guest_score; $theirs = $m->host_user_id === $pilot->id ? $m->guest_score : $m->host_score; @endphp
                <tr>
                    <td>{{ $m->finished_at?->diffForHumans() }}</td>
                    <td>@if ($opp)<a href="{{ route('profile', $opp) }}">{{ $opp->name }}</a>@else — @endif</td>
                    <td>{{ $mine }} – {{ $theirs }}</td>
                    <td>@if ($m->winner_user_id === $pilot->id)<span class="win">Won</span>@elseif ($m->winner_user_id)<span class="loss">Lost</span>@else Draw @endif</td>
                </tr>
            @endforeach
            </tbody>
        </table>
    @endif
</section>
@endsection
