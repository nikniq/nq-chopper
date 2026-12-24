@php
    $metaTitle = trim($__env->yieldContent('meta_title')) ?: 'NQ Chopper · Free helicopter rescue & strategy game';
    $metaDescription = trim($__env->yieldContent('meta_description')) ?: 'NQ Chopper: a free side-scrolling helicopter rescue shooter. Rescue hostages, command troops, buy upgrades, take on daily challenges and duel friends online.';
@endphp
<meta name="description" content="{{ $metaDescription }}">
<link rel="canonical" href="{{ url()->current() }}">
<meta name="theme-color" content="#1b4f9c">
<meta property="og:site_name" content="NQ Chopper">
<meta property="og:title" content="{{ $metaTitle }}">
<meta property="og:description" content="{{ $metaDescription }}">
<meta property="og:type" content="website">
<meta property="og:url" content="{{ url()->current() }}">
<meta property="og:image" content="{{ asset('img/og-image.jpg') }}">
<meta property="og:image:width" content="1035">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A rescue helicopter over a volcanic battlefield with tanks and the home base">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{{ $metaTitle }}">
<meta name="twitter:description" content="{{ $metaDescription }}">
<meta name="twitter:image" content="{{ asset('img/og-image.jpg') }}">
<link rel="icon" href="{{ asset('favicon.ico') }}" sizes="any">
<link rel="icon" href="{{ asset('icon.svg') }}" type="image/svg+xml">
<link rel="apple-touch-icon" href="{{ asset('apple-touch-icon.png') }}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="NQ Chopper">
<link rel="manifest" href="{{ asset('manifest.webmanifest') }}">
<script>if ('serviceWorker' in navigator) { window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); }); }</script>
