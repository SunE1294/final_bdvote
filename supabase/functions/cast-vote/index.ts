import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { ethers } from 'npm:ethers@6.13.2';

/**
 * VERSION: 2.4 - Hex Encoding & Hardened Security
 */

const TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes

async function verifyToken(token: string, secret: string) {
  if (!token) return null;

  try {
    const decoded = atob(token);
    const [voterId, tsStr, sigHex] = decoded.split('|');
    const timestamp = parseInt(tsStr, 10);

    // Check expiration
    if (Date.now() - timestamp > TOKEN_TTL_MS) {
      console.error(`[verifyToken] Expired: ${voterId}`);
      return null;
    }

    // Convert Hex Sig back to Uint8Array
    const sigBytes = new Uint8Array(sigHex.match(/.{1,2}/g)!.map(byte => parseInt(byte, 16)));

    // Verify HMAC
    const payload = `${voterId}|${tsStr}`;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );

    const valid = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(payload));

    if (valid) console.log(`[verifyToken] Authorized: ${voterId}`);
    else console.error(`[verifyToken] Signature Mismatch: ${voterId}`);

    return valid ? voterId : null;
  } catch (e) {
    console.error(`[verifyToken] Fatal Error: ${e.message}`);
    return null;
  }
}

const BD_VOTE_ABI = [
  "function castVote(bytes32 voterIdHash, bytes32 candidateHash, string candidateName) external returns (bytes32 receiptHash)",
  "function checkHasVoted(bytes32 voterIdHash) external view returns (bool)"
];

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
    const deployerKey = Deno.env.get('BD_VOTE_DEPLOYER_PRIVATE_KEY');
    const contractAddress = Deno.env.get('BD_VOTE_CONTRACT_ADDRESS');

    const body = await req.json().catch(() => ({}));
    const { verification_token, candidate_id } = body;

    const voter_id = await verifyToken(verification_token, hmacSecret || '');
    if (!voter_id) {
      return new Response(JSON.stringify({ error: 'ভেরিফিকেশন টোকেন অবৈধ। আবার চেষ্টা করুন।' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    // Load Voter & Candidate
    const { data: voter } = await admin.from('voters_master').select('*').eq('id', voter_id).single();
    const { data: candidate } = await admin.from('candidates').select('*').eq('id', candidate_id).single();

    if (!voter || !candidate) throw new Error('Record not found');
    if (voter.has_voted) return new Response(JSON.stringify({ error: 'আপনি ইতিমধ্যে ভোট দিয়েছেন।' }), { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    // Blockchain Transaction
    const provider = new ethers.JsonRpcProvider('https://sepolia.base.org');
    const wallet = new ethers.Wallet(deployerKey!, provider);
    const contract = new ethers.Contract(contractAddress!, BD_VOTE_ABI, wallet);

    const hashSalt = Deno.env.get('VOTER_HASH_SALT') || 'fallback';
    const voterIdHash = ethers.keccak256(ethers.toUtf8Bytes(`${hashSalt}:${voter.voter_id}`));
    const candidateHash = ethers.keccak256(ethers.toUtf8Bytes(`${hashSalt}:candidate:${candidate_id}`));

    const tx = await contract.castVote(voterIdHash, candidateHash, candidate.full_name);
    await tx.wait();

    // Finalize in DB
    await admin.from('votes').insert({
      candidate_id,
      constituency_id: voter.constituency_id,
      tx_hash: tx.hash,
      voter_id_hash: voterIdHash,
      status: 'confirmed'
    });

    await Promise.all([
      admin.from('voters_master').update({ has_voted: true }).eq('id', voter_id),
      admin.rpc('increment_vote_count', { p_candidate_id: candidate_id })
    ]);

    return new Response(JSON.stringify({ success: true, tx_hash: tx.hash }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (err) {
    console.error(`[Runtime Error] ${err.message}`);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
