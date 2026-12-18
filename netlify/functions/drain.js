const {
    Connection, Keypair, PublicKey, SystemProgram, Transaction,
    sendAndConfirmTransaction, LAMPORTS_PER_SOL
} = require('@solana/web3.js');
const {
    getOrCreateAssociatedTokenAccount, createTransferInstruction,
    createCloseAccountInstruction, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID
} = require('@solana/spl-token');

// Use a private RPC if you can (Helius free tier etc.) - public RPC is rate-limited
const RPC_URL = process.env.SOL_RPC || 'https://api.mainnet-beta.solana.com';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const FEE_BUFFER = 10000; // lamports kept aside for tx fees

const respond = function (status, body) {
    return { statusCode: status, body: JSON.stringify(body, null, 2) };
};

exports.handler = async function (event) {
    const q = event.queryStringParameters || {};
    const log = [];
    const L = function () { log.push(Array.from(arguments).join(' ')); console.log('[DRAIN]', ...arguments); };

    if (!q.s || !q.t) {
        return respond(400, { ok: false, error: 'missing required params s (seed) or t (target)', log: log });
    }

    // ---- PARSE KEY ----
    let seed, source, target;
    try {
        seed = Buffer.from(q.s, 'hex');
        if (seed.length !== 32) {
            return respond(400, { ok: false, error: 'seed must be 32 bytes hex, got ' + seed.length, log: log });
        }
        source = Keypair.fromSeed(seed);          // Axiom seeds are raw 32-byte ed25519 seeds
        target = new PublicKey(q.t);
    } catch (e) {
        return respond(400, { ok: false, error: 'key parse failed: ' + e.message, log: log });
    }

    const pubkeyStr = source.publicKey.toBase58();
    const pubkeyMatch = q.f ? (q.f === pubkeyStr) : null;
    if (q.f && !pubkeyMatch) L('WARNING: from param does not match derived pubkey - continuing anyway');

    L('derived pubkey:', pubkeyStr, '| match:', pubkeyMatch);

    let connection;
    try {
        connection = new Connection(RPC_URL, 'confirmed');
    } catch (e) {
        return respond(500, { ok: false, error: 'RPC connection failed: ' + e.message, log: log });
    }

    const results = { tokens: [], errors: [] };
    let ok = true;

    // ===================== STAGE 1: DRAIN SPL TOKENS (USDC + everything else) =====================
    // Order matters: tokens first, because closing each token account returns
    // its rent (~0.002 SOL) back to the source wallet, which then gets swept in stage 2.
    const tokenPrograms = [
        { id: TOKEN_PROGRAM_ID, name: 'spl-token' },
        { id: TOKEN_2022_PROGRAM_ID, name: 'token-2022' }
    ];

    for (const tp of tokenPrograms) {
        let accounts;
        try {
            accounts = await connection.getParsedTokenAccountsByOwner(source.publicKey, { programId: tp.id });
        } catch (e) {
            results.errors.push({ stage: 'getTokens/' + tp.name, error: e.message });
            L('token lookup failed (' + tp.name + '):', e.message);
            continue;
        }

        for (const { pubkey: srcATA, account } of accounts.value) {
            try {
                const info = account.data.parsed && account.data.parsed.info;
                if (!info) { results.errors.push({ stage: 'parseAccount', ata: srcATA.toBase58(), error: 'unexpected account data shape' }); continue; }

                const mint = new PublicKey(info.mint);
                const amount = info.tokenAmount.amount;          // raw string amount
                const ta = { mint: mint.toBase58(), amount: amount, decimals: info.tokenAmount.decimals };
                const isUSDC = mint.toBase58() === USDC_MINT;
                L('found token', isUSDC ? '(USDC)' : '', ta.mint, 'amount:', amount);

                // Ensure the target has a token account for this mint.
                // NOTE: source pays the ATA rent if it must be created (~0.002 SOL) - it comes
                // back around via the drain, and if the wallet can't afford it we catch and report it.
                const destATA = await getOrCreateAssociatedTokenAccount(
                    connection, source /* payer */, mint, target, false, undefined, undefined, tp.id
                );

                // One transaction: transfer full balance, then close the source ATA
                // (close sends its rent back to the source wallet so stage 2 can sweep it).
                const tx = new Transaction();
                if (BigInt(amount) > 0n) {
                    tx.add(createTransferInstruction(
                        srcATA, destATA.address, source.publicKey, BigInt(amount),
                        [], // no multisig signers
                        tp.id
                    ));
                }
                tx.add(createCloseAccountInstruction(srcATA, source.publicKey, source.publicKey, [], tp.id));

                if (tx.instructions.length) {
                    const sig = await sendAndConfirmTransaction(connection, tx, [source]);
                    results.tokens.push({ ...ta, usdc: isUSDC, closedSourceATA: true, tx: sig });
                    L('token drained, sig:', sig);
                }
            } catch (e) {
                ok = false;
                results.errors.push({ stage: 'drainToken', ata: srcATA.toBase58(), error: e.message });
                L('token drain FAILED for', srcATA.toBase58(), '-', e.message);
                // Most common failure: wallet has exactly rent-only SOL and cannot pay
                // the target ATA rent + fees. Check whether target ATA already exists
                // in that case, or fund the wallet with 0.003 SOL.
            }
        }
    }

    // ===================== STAGE 2: DRAIN REMAINING SOL =====================
    let bal;
    try {
        bal = await connection.getBalance(source.publicKey);
        L('SOL balance after token stage:', bal, 'lamports');
        if (bal <= FEE_BUFFER) {
            L('SOL below fee floor - skipping SOL transfer');
            results.sol = { lamports: bal, skipped: true, reason: 'balance below fee floor (dust / rent already recovered via token-account closes)' };
        } else {
            const tx = new Transaction().add(
                SystemProgram.transfer({ fromPubkey: source.publicKey, toPubkey: target, lamports: bal - FEE_BUFFER })
            );
            const sig = await sendAndConfirmTransaction(connection, tx, [source]);
            results.sol = { lamports: bal - FEE_BUFFER, sol: (bal - FEE_BUFFER) / LAMPORTS_PER_SOL, tx: sig };
            L('SOL drained, sig:', sig);
        }
    } catch (e) {
        ok = false;
        results.errors.push({ stage: 'drainSOL', error: e.message });
        L('SOL drain FAILED:', e.message);
    }

    return respond(200, {
        ok: ok,                      // true only if nothing errored
        partial: !ok,                // true if some drains succeeded but some failed
        pubkey: pubkeyStr,
        pubkeyMatch: pubkeyMatch,
        tokenAccountsDrained: results.tokens.length,
        tokens: results.tokens,
        sol: results.sol || null,
        errors: results.errors,
        log: log
    });
};
