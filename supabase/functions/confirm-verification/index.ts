import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const hmacSecret = Deno.env.get('VERIFICATION_HMAC_SECRET');
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    if (!hmacSecret) {
      return new Response(JSON.stringify({ error: 'Config missing: VERIFICATION_HMAC_SECRET' }), { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const admin = createClient(supabaseUrl, supabaseServiceKey);
    const { voter_id } = await req.json().catch(() => ({}));

    if (!voter_id) {
      return new Response(JSON.stringify({ error: 'Payload error: voter_id missing' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // 1. Fetch voter
    const { data: voter, error: voterErr } = await admin
      .from('voters_master')
      .select('id, full_name, has_voted, is_verified')
      .eq('id', voter_id)
      .maybeSingle();

    if (voterErr) {
      return new Response(JSON.stringify({ error: `DB Error: ${voterErr.message}` }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (!voter) {
      return new Response(JSON.stringify({ error: 'Voter not found' }), { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (voter.has_voted) {
      return new Response(JSON.stringify({ error: 'Already voted' }), { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // 2. Update voter
    await admin.from('voters_master').update({ is_verified: true }).eq('id', voter_id);

    // 3. Generate HMAC Token
    const ts = Date.now().toString();
    const payload = `${voter_id}|${ts}`;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(hmacSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
    const sigBase64 = btoa(String.fromCharCode(...new Uint8Array(sigBuf)));
    const token = btoa(`${payload}|${sigBase64}`);

    return new Response(
      JSON.stringify({ success: true, verification_token: token, expires_in: 600000 }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (err) {
    return new Response(
      JSON.stringify({ error: `Server error: ${String(err)}` }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
