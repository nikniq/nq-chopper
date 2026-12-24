@extends('layouts.app')
@section('title', $boards[$board].' leaderboard · NQ Chopper')
@section('meta_title', $boards[$board].' leaderboard · NQ Chopper')
@section('meta_description', 'The top NQ Chopper pilots on the '.$boards[$board].' board. Best run per pilot. Play free in your browser and put your name on it.')

@section('content')
<section class="hero compact"><h1>Leaderboard</h1><p class="tagline">Best run per pilot. Top 50.</p></section>

<nav class="tabs">
    @foreach ($boards as $key => $label)
        <a class="tab {{ $key === $board ? 'active' : '' }}" href="{{ route('leaderboard', ['board' => $key]) }}">{{ $label }}</a>
    @endforeach
</nav>

<section class="leaderboard">
@if ($board === 'duels')
    <h2>Duels</h2>
    <p class="muted">Finished online 1v1 matches, ranked by wins.</p>
    @if ($duels->isEmpty())
        <p class="muted">No duels finished yet.</p>
    @else
        <table class="board">
            <thead><tr><th>#</th><th>Pilot</th><th>Wins</th><th>Played</th><th>Win rate</th></tr></thead>
            <tbody>
            @foreach ($duels as $i => $d)
                <tr @class(['me' => $me && $d['user']->id === $me->id])>
                    <td class="rank">@if ($i < 3)<span class="medal" title="Rank {{ $i + 1 }}">{{ ['🥇', '🥈', '🥉'][$i] }}</span>@else{{ $i + 1 }}@endif</td>
                    <td class="who"><span class="lb-avatar" aria-hidden="true">{{ mb_strtoupper(mb_substr($d['user']->name, 0, 1)) }}</span><a href="{{ route('profile', $d['user']) }}">{{ $d['user']->name }}</a></td>
                    <td>{{ $d['wins'] }}</td>
                    <td>{{ $d['played'] }}</td>
                    <td class="score"><span class="bar" style="--w: {{ $d['rate'] }}%"></span><span class="val">{{ $d['rate'] }}%</span></td>
                </tr>
            @endforeach
            </tbody>
        </table>
    @endif
@else
    @if ($board === 'daily')
        <div class="daynav">
            <a class="btn btn-ghost" href="{{ route('leaderboard', ['board' => 'daily', 'day' => $prevDay]) }}">&larr; {{ $prevDay }}</a>
            <h2>Daily Challenge &middot; {{ $day }}</h2>
            @if ($nextDay)<a class="btn btn-ghost" href="{{ route('leaderboard', ['board' => 'daily', 'day' => $nextDay]) }}">{{ $nextDay }} &rarr;</a>@else<span class="muted">Today</span>@endif
        </div>
        @if ($day === \App\Models\Score::today())<p class="muted">Not flown yet? <a href="{{ route('game', ['daily' => 1]) }}">Take today's challenge.</a></p>@endif
    @else
        <h2>{{ $boards[$board] }}</h2>
    @endif

    @auth
        @if ($myRank)
            <p class="myrank">Your rank: <strong>#{{ $myRank['rank'] }}</strong> with {{ number_format($myRank['score']) }}@if ($myRank['gap']) &middot; {{ number_format($myRank['gap']) }} behind {{ $myRank['ahead'] }}@endif</p>
        @else
            <p class="myrank muted">You have no run on this board yet.</p>
        @endif
    @endauth

    @if ($totals['runs'] > 0)
        <div class="stats">
            <div class="stat"><span class="num">{{ number_format($totals['pilots']) }}</span><span class="lbl">Pilots</span></div>
            <div class="stat"><span class="num">{{ number_format($totals['runs']) }}</span><span class="lbl">Runs</span></div>
            <div class="stat"><span class="num">{{ number_format($totals['rescued']) }}</span><span class="lbl">Hostages rescued</span></div>
            <div class="stat"><span class="num">{{ $totals['topWave'] }}</span><span class="lbl">Highest wave</span></div>
        </div>
    @endif

    @if ($rows->isEmpty())
        <p class="muted">No scores on this board yet.</p>
    @else
        @php
            $ranks = []; $rank = 0; $prev = null;
            foreach ($rows as $i => $row) { if ($row->score !== $prev) { $rank = $i + 1; $prev = $row->score; } $ranks[$i] = $rank; }
            $top = max(1, (int) $rows->first()->score);
            $medals = [1 => '🥇', 2 => '🥈', 3 => '🥉'];
            $podium = $rows->take(3);
        @endphp
        @if ($podium->count() >= 2)
            <ol class="podium" aria-label="Top pilots">
                @foreach ([1, 0, 2] as $slot)
                    @if ($podium->has($slot))
                        @php $row = $podium[$slot]; $r = $ranks[$slot]; @endphp
                        <li @class(['pod', 'pod-'.$r, 'me' => auth()->check() && $row->user_id === auth()->id()])>
                            <span class="pod-avatar" aria-hidden="true">{{ mb_strtoupper(mb_substr($row->user->name, 0, 1)) }}</span>
                            <span class="pod-medal" aria-hidden="true">{{ $medals[$r] ?? '' }}</span>
                            <a class="pod-name" href="{{ route('profile', $row->user) }}">{{ $row->user->name }}</a>
                            <span class="pod-score">{{ number_format($row->score) }}</span>
                            <span class="pod-meta">Wave {{ $row->wave }} &middot; {{ $row->rescued }} rescued</span>
                            <span class="pod-step"><span class="sr-only">Rank </span>{{ $r }}</span>
                        </li>
                    @endif
                @endforeach
            </ol>
        @endif
        <table class="board">
            <thead><tr><th>#</th><th>Pilot</th><th>Score</th><th>Wave</th><th>Rescued</th><th>When</th></tr></thead>
            <tbody>
            @foreach ($rows as $i => $row)
                @php $r = $ranks[$i]; @endphp
                <tr @class(['me' => auth()->check() && $row->user_id === auth()->id(), 'top'.$r => $r <= 3])>
                    <td class="rank">@if ($r <= 3)<span class="medal" title="Rank {{ $r }}">{{ $medals[$r] }}</span>@else{{ $r }}@endif</td>
                    <td class="who"><span class="lb-avatar" aria-hidden="true">{{ mb_strtoupper(mb_substr($row->user->name, 0, 1)) }}</span><a href="{{ route('profile', $row->user) }}">{{ $row->user->name }}</a>@if (auth()->check() && $row->user_id === auth()->id())<span class="you">YOU</span>@endif</td>
                    <td class="score"><span class="bar" style="--w: {{ round(100 * $row->score / $top) }}%"></span><span class="val">{{ number_format($row->score) }}</span></td>
                    <td><span class="wave">{{ $row->wave }}</span></td>
                    <td>{{ $row->rescued }}</td>
                    <td class="muted when">{{ $row->created_at->diffForHumans() }}</td>
                </tr>
            @endforeach
            </tbody>
        </table>
    @endif
@endif
</section>
@endsection
