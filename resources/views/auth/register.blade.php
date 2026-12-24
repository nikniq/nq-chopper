@extends('layouts.app')
@section('title', 'Register · NQ Chopper')

@section('content')
<section class="card">
    <h1>Join the squadron</h1>
    <p class="muted">Free, takes 20 seconds. Pick a pilot name for the leaderboard.</p>
    <p class="claim-note" id="claimNote" hidden></p>
    <ul class="perks">
        <li><span aria-hidden="true">🏆</span> Your scores on the all-time, weekly and daily leaderboards</li>
        <li><span aria-hidden="true">⚔️</span> 1v1 duels and co-op with friends online</li>
        <li><span aria-hidden="true">🎖️</span> A pilot profile with your best runs and duel record</li>
        <li><span aria-hidden="true">📅</span> A ranked shot at the Daily Challenge every day</li>
    </ul>
    @include('partials.social-login')
    <form method="POST" action="{{ route('register') }}">
        @csrf
        <label>Pilot name
            <input type="text" name="name" value="{{ old('name') }}" required autofocus maxlength="30" autocomplete="nickname">
        </label>
        @error('name')<p class="error">{{ $message }}</p>@enderror
        <label>Email
            <input type="email" name="email" value="{{ old('email') }}" required autocomplete="email">
        </label>
        @error('email')<p class="error">{{ $message }}</p>@enderror
        <label>Password <span class="muted">(8+ characters)</span>
            <input type="password" name="password" required autocomplete="new-password">
        </label>
        @error('password')<p class="error">{{ $message }}</p>@enderror
        <label>Confirm password
            <input type="password" name="password_confirmation" required autocomplete="new-password">
        </label>
        <button type="submit" class="btn btn-big">Create account</button>
    </form>
    <p class="muted">Already registered? <a href="{{ route('login') }}">Log in</a></p>
</section>
<script>
(function () {
    try {
        var r = JSON.parse(localStorage.getItem('nqPendingRun') || 'null');
        if (r && r.score > 0 && Date.now() - r.at < 2 * 864e5) {
            var n = document.getElementById('claimNote');
            n.textContent = '🚁 Your guest run of ' + r.score.toLocaleString() + ' (wave ' + r.wave + ') will be added to the leaderboard as soon as you sign up.';
            n.hidden = false;
        }
    } catch (e) {}
})();
</script>
@endsection
