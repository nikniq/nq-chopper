<?php

namespace Tests\Feature;

use App\Models\GameMatch;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ChallengeTest extends TestCase
{
    use RefreshDatabase;

    public function test_challenged_pilot_sees_and_accepts_the_challenge(): void
    {
        $host = User::factory()->create(['name' => 'Maverick']);
        $rival = User::factory()->create(['name' => 'Iceman']);

        $this->actingAs($host)->post(route('matches.challenge', $rival))->assertRedirect();
        $match = GameMatch::where('host_user_id', $host->id)->firstOrFail();
        $this->assertSame($rival->id, $match->invited_user_id);

        $this->actingAs($rival)->get(route('multiplayer'))->assertOk()
            ->assertSee("You've been challenged", false)->assertSee('Maverick')->assertSee('class="nav-badge"', false);

        $this->get(route('matches.invite', ['code' => $match->code]))->assertRedirect(route('game', ['code' => $match->code]));
        $this->assertSame('active', $match->fresh()->status);
        $this->assertSame($rival->id, $match->fresh()->guest_user_id);
    }

    public function test_other_pilots_cannot_take_a_private_challenge(): void
    {
        $host = User::factory()->create();
        $rival = User::factory()->create();
        $stranger = User::factory()->create();

        $this->actingAs($host)->post(route('matches.challenge', $rival));
        $match = GameMatch::where('host_user_id', $host->id)->firstOrFail();

        $this->actingAs($stranger)->get(route('matches.invite', ['code' => $match->code]))->assertRedirect(route('multiplayer'));
        $this->assertSame('waiting', $match->fresh()->status);
    }

    public function test_pilots_cannot_challenge_themselves(): void
    {
        $user = User::factory()->create();

        $this->actingAs($user)->post(route('matches.challenge', $user))->assertRedirect(route('profile', $user));
        $this->assertSame(0, GameMatch::count());
    }
}
