<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Collection as SupportCollection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

#[Fillable(['score', 'wave', 'rescued', 'mode', 'day'])]
class Score extends Model
{
    protected function casts(): array
    {
        return ['day' => 'date'];
    }

    /** Today's Daily Challenge date (UTC) and the seed everyone shares for it. */
    public static function today(): string
    {
        return now('UTC')->toDateString();
    }

    public static function dailySeed(?string $day = null): int
    {
        return (int) (crc32('nq-daily-'.($day ?? static::today())) & 0x7fffffff);
    }

    /**
     * Period boards for the leaderboard page: alltime | monthly | weekly | daily.
     * Monthly and weekly are solo runs recorded since the start of the period.
     */
    public static function periodQuery(string $board, ?string $day = null)
    {
        return match ($board) {
            'daily' => static::board('daily', $day),
            'monthly' => static::board('solo')->where('created_at', '>=', now()->startOfMonth()),
            'weekly' => static::board('solo')->where('created_at', '>=', now()->startOfWeek()),
            default => static::board('solo'),
        };
    }

    /** @return Collection<int, Score> best run per pilot, highest first */
    public static function periodBoard(string $board, ?string $day = null, int $limit = 50): Collection
    {
        $best = static::periodQuery($board, $day)->select('user_id', DB::raw('MAX(score) as best'))->groupBy('user_id');

        return static::periodQuery($board, $day)
            ->joinSub($best, 'best', fn ($join) => $join->on('scores.user_id', '=', 'best.user_id')->on('scores.score', '=', 'best.best'))
            ->with('user')
            ->select('scores.*')
            ->orderByDesc('scores.score')
            ->orderBy('scores.created_at')
            ->get()
            ->unique('user_id')
            ->take($limit)
            ->values();
    }

    /** @return array{rank: int, score: int, gap: int|null, ahead: string|null}|null the pilot's position on a period board */
    public static function periodRank(string $board, ?string $day, User $user): ?array
    {
        $mine = (int) static::periodQuery($board, $day)->where('user_id', $user->id)->max('score');
        if ($mine === 0 && ! static::periodQuery($board, $day)->where('user_id', $user->id)->exists()) {
            return null;
        }
        $better = static::periodQuery($board, $day)->select('user_id')->where('user_id', '!=', $user->id)
            ->groupBy('user_id')->havingRaw('MAX(score) > ?', [$mine])->get()->count();

        // The nearest pilot ahead, so the page can show what it takes to climb
        $ahead = $better === 0 ? null : static::periodQuery($board, $day)->with('user')->where('user_id', '!=', $user->id)
            ->where('score', '>', $mine)->orderBy('score')->orderByDesc('created_at')->first();

        return ['rank' => $better + 1, 'score' => $mine, 'gap' => $ahead ? $ahead->score - $mine : null, 'ahead' => $ahead?->user?->name];
    }

    /** @return array{pilots: int, runs: int, rescued: int, topWave: int} totals for a period board */
    public static function periodTotals(string $board, ?string $day = null): array
    {
        $t = static::periodQuery($board, $day)
            ->selectRaw('COUNT(DISTINCT user_id) as pilots, COUNT(*) as runs, COALESCE(SUM(rescued), 0) as rescued, COALESCE(MAX(wave), 0) as top_wave')
            ->toBase()->first();

        return ['pilots' => (int) $t->pilots, 'runs' => (int) $t->runs, 'rescued' => (int) $t->rescued, 'topWave' => (int) $t->top_wave];
    }

    /** Query scoped to one board: the all-time solo board or one day's challenge. */
    public static function board(string $mode = 'solo', ?string $day = null)
    {
        $q = static::query()->where('mode', $mode);

        return $mode === 'daily' ? $q->whereDate('day', $day ?? static::today()) : $q;
    }

    protected static function booted(): void
    {
        static::saved(fn () => static::forgetBoards());
        static::deleted(fn () => static::forgetBoards());
    }

    private static function boardKey(string $mode): string
    {
        // v2: plain arrays only. Serialized Eloquent models in the cache failed to
        // unserialize on the production host (__PHP_Incomplete_Class).
        return $mode === 'daily' ? 'lb2:daily:'.static::today() : 'lb2:solo';
    }

    public static function forgetBoards(): void
    {
        Cache::forget(static::boardKey('solo'));
        Cache::forget(static::boardKey('daily'));
    }

    /**
     * Cached top-10 board for the front page as plain rows:
     * ['user_id' => int, 'name' => string, 'score' => int, 'wave' => int, 'rescued' => int].
     * Invalidated on every saved or deleted score; never stores model objects.
     *
     * @return SupportCollection<int, array{user_id: int, name: string, score: int, wave: int, rescued: int}>
     */
    public static function cachedLeaderboard(string $mode = 'solo'): SupportCollection
    {
        $key = static::boardKey($mode);
        $build = fn () => static::leaderboard(10, $mode)->map(fn (Score $s) => [
            'user_id' => (int) $s->user_id,
            'name' => (string) ($s->user?->name ?? 'Unknown pilot'),
            'score' => (int) $s->score,
            'wave' => (int) $s->wave,
            'rescued' => (int) $s->rescued,
        ])->values()->all();

        $rows = Cache::remember($key, 120, $build);
        if (! is_array($rows) || ($rows !== [] && ! is_array($rows[0] ?? null))) {
            Cache::forget($key);
            $rows = $build();
        }

        return collect($rows);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /**
     * Best score per player, highest first.
     *
     * @return Collection<int, Score>
     */
    public static function leaderboard(int $limit = 10, string $mode = 'solo', ?string $day = null): Collection
    {
        $best = static::board($mode, $day)
            ->select('user_id', DB::raw('MAX(score) as best'))
            ->groupBy('user_id');

        return static::board($mode, $day)
            ->joinSub($best, 'best', fn ($join) => $join->on('scores.user_id', '=', 'best.user_id')->on('scores.score', '=', 'best.best'))
            ->with('user')
            ->select('scores.*')
            ->orderByDesc('scores.score')
            ->orderBy('scores.created_at')
            ->get()
            ->unique('user_id')
            ->take($limit)
            ->values();
    }

    public static function bestFor(User $user, string $mode = 'solo', ?string $day = null): int
    {
        return (int) static::board($mode, $day)->where('user_id', $user->id)->max('score');
    }

    /**
     * 1-based position of this score among every player's best score.
     */
    /** Where a score would land on a board if it were posted now (used to tempt guests to sign up). */
    public static function wouldRank(string $mode, int $score, ?string $day = null): int
    {
        return static::board($mode, $day)->select('user_id')->groupBy('user_id')->havingRaw('MAX(score) > ?', [$score])->get()->count() + 1;
    }

    public static function rankOf(Score $score): int
    {
        $better = static::board($score->mode, $score->day?->toDateString())
            ->select('user_id')
            ->where('user_id', '!=', $score->user_id)
            ->groupBy('user_id')
            ->havingRaw('MAX(score) > ?', [$score->score])
            ->get()
            ->count();

        return $better + 1;
    }
}
