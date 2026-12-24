<!DOCTYPE html>
<html lang="{{ str_replace('_', '-', app()->getLocale()) }}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    @php
    $gameTitle = !empty($match) ? 'Online match '.$match['code'].' · NQ Chopper' : (!empty($daily) ? 'Daily Challenge '.$daily['day'].' · NQ Chopper' : 'Play NQ Chopper · Free in your browser');
@endphp
    <title>{{ $gameTitle }}</title>
    @section('meta_title', $gameTitle)
    @if (!empty($daily)) @section('meta_description', 'Today every pilot flies the same NQ Chopper world. One shot at the daily board, resetting at midnight UTC. Can you top it?') @endif
    <link rel="stylesheet" href="{{ asset('css/game.css') }}?v={{ filemtime(public_path('css/game.css')) }}">
    <link rel="stylesheet" href="{{ asset('css/nav.css') }}?v={{ filemtime(public_path('css/nav.css')) }}">
    @include('partials.head-meta')
    <meta name="csrf-token" content="{{ csrf_token() }}">
    @include('partials.analytics')
</head>
<body>
    <a class="skip-link" href="#gameCanvas">Skip to game</a>
    @include('partials.nav')
    @if (!empty($match) || !empty($daily) || !auth()->check())
    <div id="topbar">
        @if (!empty($match))
            <span>Online match <strong>{{ $match['code'] }}</strong> &middot; <a href="{{ route('multiplayer') }}">Lobby</a>
                @if ($match['role'] === 'host' && empty($match['opponent']))
                    &middot; <button type="button" class="linkbtn" id="copyInvite" data-link="{{ route('matches.invite', ['code' => $match['code']]) }}">Copy invite link</button>
                @endif
            </span>
        @elseif (!empty($daily))
            <span>Daily Challenge <strong>{{ $daily['day'] }}</strong> &middot; <a href="{{ route('game') }}">Free play</a></span>
        @endif
        @guest
            <span><a href="{{ route('login') }}">Log in</a> or <a href="{{ route('register') }}">sign up</a> to save your scores</span>
        @endguest
    </div>
    @endif
    <div id="score">Score: 0 | Rescued: 0</div>
    <div id="controls">
        <span id="keyHelp"><kbd>Arrows</kbd>/<kbd>WASD</kbd> Fly &nbsp;·&nbsp; <kbd>Space</kbd> Shoot &nbsp;·&nbsp; <kbd>G</kbd> Boost &nbsp;·&nbsp; <kbd>V</kbd> Air missile &nbsp;·&nbsp; <kbd>C</kbd> Barrage &nbsp;·&nbsp; <kbd>B</kbd> Bomb &nbsp;·&nbsp; <kbd>1</kbd>-<kbd>4</kbd> Buy &nbsp;·&nbsp; <kbd>5</kbd>/<kbd>H</kbd> Airstrike &nbsp;·&nbsp; <kbd>6</kbd> Hold/advance &nbsp;·&nbsp; <kbd>7</kbd> Load/drop troops &nbsp;·&nbsp; <kbd>8</kbd>/<kbd>9</kbd>/<kbd>0</kbd> Engine, bay, repair &nbsp;·&nbsp; <kbd>F</kbd> Flares &nbsp;·&nbsp; <kbd>N</kbd>/<kbd>O</kbd> Missiles, warheads &nbsp;·&nbsp; <kbd>T</kbd> Tech tree &nbsp;·&nbsp; <kbd>L</kbd> Winch &nbsp;·&nbsp; <kbd>Y</kbd>/<kbd>U</kbd> Reactive armor, jammer &nbsp;·&nbsp; <kbd>J</kbd>/<kbd>K</kbd> Rocket team, drone &nbsp;·&nbsp; <kbd>P</kbd> Pause &nbsp;·&nbsp; <kbd>M</kbd> Mute &nbsp;·&nbsp; <kbd>X</kbd> Fullscreen &nbsp;·&nbsp; <kbd>R</kbd> Restart</span>
        <span id="touchHelp" style="display:none">Left thumb steers (let go to hover) &nbsp;·&nbsp; Right thumb: Fire, Bomb, Boost &nbsp;·&nbsp; Shop for troops</span>
        <button id="muteBtn" type="button" aria-pressed="false">Sound: On</button><button id="fullscreenBtn" type="button">Fullscreen</button>
    </div>
    <div id="shop">
        <span id="shopLabel">Credits <strong id="credits">$0</strong></span>
        <button id="buySoldier" class="shop-btn" type="button" disabled>Soldier <span class="price">$50</span></button>
        <button id="buyTank" class="shop-btn" type="button" disabled>Tank <span class="price">$200</span></button>
        <button id="buyRpg" class="shop-btn tech-unit" type="button" disabled hidden>Rocket team <span class="price">$90</span></button>
        <button id="buyDrone" class="shop-btn tech-unit" type="button" disabled hidden>Drone <span class="price">$150</span></button>
        <button id="techBtn" class="shop-btn tech" type="button" aria-expanded="false" aria-controls="techTree">Tech tree <span class="price">T</span></button>
        <button id="buyGun" class="shop-btn upgrade" type="button" disabled>Guns<span class="lvl"></span> <span class="price">$150</span></button>
        <button id="buyArmor" class="shop-btn upgrade" type="button" disabled>Armor<span class="lvl"></span> <span class="price">$150</span></button>
        <button id="buyEngine" class="shop-btn upgrade" type="button" disabled>Engine<span class="lvl"></span> <span class="price">$200</span></button>
        <button id="buyBay" class="shop-btn upgrade" type="button" disabled>Bomb bay<span class="lvl"></span> <span class="price">$200</span></button>
        <button id="buyRepair" class="shop-btn upgrade" type="button" disabled>Auto-repair<span class="lvl"></span> <span class="price">$250</span></button>
        <button id="buyFlares" class="shop-btn upgrade" type="button" disabled>Flares<span class="lvl"></span> <span class="price">$150</span></button>
        <button id="buyMissiles" class="shop-btn upgrade" type="button" disabled>Missiles<span class="lvl"></span> <span class="price">$200</span></button>
        <button id="buyWinch" class="shop-btn upgrade" type="button" disabled>Winch<span class="lvl"></span> <span class="price">$250</span></button>
        <button id="buyWarhead" class="shop-btn upgrade" type="button" disabled title="Warheads: missiles hit harder and blast nearby enemies (O)">Warheads<span class="lvl"></span> <span class="price">$250</span></button>
        <button id="buyPlating" class="shop-btn upgrade" type="button" disabled title="Reactive armor: less damage from rockets and drones (Y)">R-Armor<span class="lvl"></span> <span class="price">$200</span></button>
        <button id="buyJammer" class="shop-btn upgrade" type="button" disabled title="Drone jammer: nearby enemy drones can't fire and short out (U)">Jammer<span class="lvl"></span> <span class="price">$300</span></button>
        <button id="buyStrike" class="shop-btn ability" type="button" disabled>Airstrike <span class="price">$250</span></button>
        <button id="rallyBtn" class="shop-btn ability" type="button" disabled>Hold troops</button>
        <button id="troopsBtn" class="shop-btn ability" type="button" disabled><span class="lbl">Load / drop troops</span> <span class="price">0/4</span></button>
        <span id="shopHint">Troops deploy from BASE and march on the enemy base &middot; Upgrades last the whole game</span>
        <button id="shareBtn" class="shop-btn share" style="display:none" data-url="{{ url('/') }}">Share score</button>
    </div>
    <div id="playArea">
    <div id="gameWrapper">
        <div id="canvasWrapper">
            <canvas id="gameCanvas" width="640" height="400" role="img" aria-label="NQ Chopper game. A side-scrolling helicopter rescue game. Use arrow keys or WASD to fly, Space to shoot, B to bomb." tabindex="0"></canvas>
            <div id="announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div>
            <div id="touchControls" role="group" aria-label="Touch controls">
                <div id="stickZone" role="application" aria-label="Steer: drag with your left thumb. Let go to hover.">
                    <div id="stickBase" class="idle"><div id="stickKnob"></div></div>
                </div>
                <div id="sysGroup"></div>
                <div id="actionGroup">
                    <button class="touch-btn small" id="btnShop" type="button" aria-expanded="false" aria-controls="shop">Shop</button>
                    <button class="touch-btn small" id="btnTroops" type="button" aria-label="Load or drop troops">Troops</button>
                    <button class="touch-btn small" id="btnAam" type="button" aria-label="Fire air-to-air missile">AAM</button>
                    <button class="touch-btn small" id="btnBarrage" type="button" aria-label="Missile barrage: fire every missile at once">Barrage</button>
                    <button class="touch-btn small" id="btnAuto" type="button" aria-pressed="false" aria-label="Auto-fire">Auto</button>
                    <button class="touch-btn" id="btnBomb" type="button">Bomb</button>
                    <button class="touch-btn" id="btnBoost" type="button" aria-label="Jet booster">Boost</button>
                    <button class="touch-btn big" id="btnShoot" type="button">Fire</button>
                </div>
            </div>
        </div>
    </div>
    <div id="rotateHint" aria-hidden="true"><div><div class="rot-icon">📱↻</div>Rotate your phone to landscape to fly</div></div>
    </div>
    <script>window.NQ_CONFIG = { scoreUrl: @json(auth()->check() ? route('scores.store') : null), csrf: @json(csrf_token()), match: @json($match ?? null), daily: @json($daily ?? null), pingUrl: @json(auth()->check() ? route('ping') : null), boardUrl: @json(route('scores.board')), registerUrl: @json(route('register')), loginUrl: @json(route('login')) };</script>
    <script>
        (function () {
            var b = document.getElementById('copyInvite');
            if (!b) return;
            b.addEventListener('click', function () {
                var link = b.getAttribute('data-link');
                var done = function () { b.textContent = 'Invite link copied!'; setTimeout(function () { b.textContent = 'Copy invite link'; }, 2500); };
                if (navigator.clipboard) navigator.clipboard.writeText(link).then(done, function () { window.prompt('Copy this invite link', link); });
                else window.prompt('Copy this invite link', link);
            });
        })();
    </script>
    <script src="{{ asset('js/sim.js') }}?v={{ filemtime(public_path('js/sim.js')) }}"></script>
    <script src="{{ asset('js/net.js') }}?v={{ filemtime(public_path('js/net.js')) }}"></script>
    <script src="{{ asset('js/game.js') }}?v={{ filemtime(public_path('js/game.js')) }}"></script>
    @include('partials.footer')
</body>
</html>
