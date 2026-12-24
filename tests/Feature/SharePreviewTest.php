<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class SharePreviewTest extends TestCase
{
    use RefreshDatabase;

    public function test_profile_link_preview_shows_the_pilots_record(): void
    {
        $pilot = User::factory()->create(['name' => 'Iceman']);
        $pilot->scores()->create(['score' => 4200, 'wave' => 4, 'rescued' => 11]);

        $this->get(route('profile', $pilot))->assertOk()
            ->assertSee('<meta property="og:title" content="Iceman · NQ Chopper pilot">', false)
            ->assertSee('best score 4,200, wave 4', false);
    }

    public function test_pages_without_their_own_preview_use_the_default(): void
    {
        $this->get('/')->assertOk()
            ->assertSee('<meta property="og:title" content="NQ Chopper · Free helicopter rescue &amp; strategy game">', false)
            ->assertSee('<link rel="canonical" href="'.url('/').'">', false);
    }
}
