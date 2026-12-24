<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class HomeMarketingTest extends TestCase
{
    use RefreshDatabase;

    public function test_guest_sees_live_strip_and_signup_pitch(): void
    {
        User::factory()->create()->scores()->create(['score' => 7000, 'wave' => 3, 'rescued' => 5, 'mode' => 'daily', 'day' => now('UTC')->toDateString()]);

        $this->get('/')->assertOk()->assertSee('dailyCountdown', false)->assertSee('score to beat')->assertSee('7,000')
            ->assertSee('Put your name on the board')->assertSee('guestNote', false);
        $this->actingAs(User::factory()->create())->get('/')->assertOk()->assertDontSee('Put your name on the board');
    }
}
