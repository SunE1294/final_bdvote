import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

/**
 * VERSION: 2.4 - Hex Encoding Signature
 */

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') || '*';
  const corsHeaders = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  };

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const hmacSecret = Deno.env.get('VERIFICATION_HMAC_SECRET');
    const { voter_id } = await req.json();
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: voter } = await admin.from('voters_master').select('*').eq('id', voter_id).single();

    if (!voter || voter.has_voted) {
      return new Response(JSON.stringify({ error: 'Invalid voter or already voted' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    await admin.from('voters_master').update({ is_verified: true }).eq('id', voter_id);

    // Generate HMAC
    const ts = Date.now().toString();
    const payload = `${voter_id}|${ts}`;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(hmacSecret!),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));

    // Convert to Hex
    const sigHex = Array.from(new Uint8Array(sigBuf))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');

    const token = btoa(`${voter_id}|${ts}|${sigHex}`);

    return new Response(JSON.stringify({ success: true, verification_token: token }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
