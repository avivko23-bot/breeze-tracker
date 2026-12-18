const {
    Connection, Keypair, PublicKey, SystemProgram, Transaction,
    sendAndConfirmTransaction, LAMPORTS_PER_SOL
} = require('@solana/web3.js');
const {
    getOrCreateAssociatedTokenAccount, createTransferInstruction,
    createCloseAccountInstruction, TOKEN_PROGRAM_ID
} = require('@solana/spl-token');

const RPC_URL = process.env.SOL_RPC || 'https://api.mainnet-beta.solana.com';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const START = Date.now();
const BUDGET_MS = 8500; // stay under Netlify's 10s

const respond = function (status, body) {
    return { statusCode: status, body: JSON.stringify(body, null, 2) };
};

exports.handler = async function (event) {
    const q = event.queryStringParameters || {};
    const log = [];
    const L = function () { log.push(Array.from(arguments).join(' ')); console.log('[DRAIN]', ...arguments); };
    const timeLeft = function () { return BUDGET_MS - (Date.now() - START); };

    try {
        if (!q.s || !q.t) return respond(400, { ok: false, error: 'missing s or t', log: log });

        // ---- PARSE KEY ----
        let seed;
        try { seed = Buffer.from(q.s, 'hex'); } catch (e) { return respond(400, { ok: false, error: 'seed not hex: ' + e.message, log: log }); }
        if (seed.length !== 32) return respond(400, { ok: false, error: 'seed must be 32 bytes, got ' + seed.length, log: log });

        let source, target;
        try {
            source = Keypair.fromSeed(seed);
            target = new PublicKey(q.t);
        } catch (e) { return respond(400, { ok: false, error: 'key parse failed: ' + e.message, log: log }); }

        const pubkeyStr = source.publicKey.toBase58();
        L('pubkey:', pubkeyStr, 'from param match:', q.f === pubkeyStr);

        const connection = new Connection(RPC_URL, 'confirmed');

        const results = { tokens: [], errors: [] };
        const sigs = [];

        // ===================== STAGE 1: SPL TOKENS =====================
        let accounts;
        try {
            accounts = await connection.getParsedTokenAccountsByOwner(source.publicKey, { programId: TOKEN_PROGRAM_ID });
        } catch (e) {
            results.errors.push({ stage: 'getTokens', error: e.message });
            L('token lookup failed:', e.message);
        }

        if (accounts) {
            for (const { pubkey: srcATA, account } of accounts.value) {
                if (timeLeft() < 3000) { results.errors.push({ stage: 'budget', error: 'ran out of time before finishing token drains' }); break; }
                try {
                    const info = account.data.parsed && account.data.parsed.info;
                    if (!info) { results.errors.push({ stage: 'parse', ata: srcATA.toBase58(), error: 'unexpected data' }); continue; }

                    const mint = new PublicKey(info.mint);
                    const amount = BigInt(info.tokenAmount.amount);
                    L('token', mint.toBase58() === USDC_MINT ? '(USDC)' : mint.toBase58(), 'amt:', info.tokenAmount.amount);

                    // Make sure target has an ATA (source pays rent if it has to be created)
                    const destATA = await getOrCreateAssociatedTokenAccount(
                        connection, source, mint, target
                    );

                    // ONE tx: transfer + close (close returns rent to source wallet)
                    const tx = new Transaction();
                    if (amount > 0n) {
                        tx.add(createTransferInstruction(srcATA, destATA.address, source.publicKey, amount));
                    }
                    tx.add(createCloseAccountInstruction(srcATA, source.publicKey, source.publicKey));

                    const sig = await connection.sendRawTransaction(tx.serialize({ requireAllSignatures: false }), { skipPreflight: false, maxRetries: 3 });
                    sigs.push(sig);
                    results.tokens.push({
                        mint: mint.toBase58(),
                        usdc: mint.toBase58() === USDC_MINT,
                        amount: info.tokenAmount.amount,
                        tx: sig,
                        status: 'submitted'
                    });
                    L('token tx SENT (no confirm wait):', sig);
                } catch (e) {
                    results.errors.push({ stage: 'drainToken', ata: srcATA.toBase58(), error: e.message });
                    L('token drain failed:', e.message);
                }
            }
        }

        // ===================== STAGE 2: SOL SWEEP =====================
        // Sent WITHOUT waiting for token txs to confirm. Not zero-hombre
        // about fees: if sent immediately the SOL swept would include rent
        // refunds that haven't landed yet. If this tx fails for insufficient
        // funds it just gets skipped/failed - token drain already succeeded.
        try {
            if (timeLeft() > 2500) {
                const bal = await connection.getBalance(source.publicKey);
                L('SOL balance now (pre-confirm):', bal);
                if (bal > 10000) {
                    const tx = new Transaction().add(
                        SystemProgram.transfer({ fromPubkey: source.publicKey, toPubkey: target, lamports: bal - 5000 })
                    );
                    const sig = await connection.sendRawTransaction(tx.serialize({ requireAllSignatures: false }), { maxRetries: 3 });
                    sigs.push(sig);
                    results.sol = { lamports: bal - 5000, tx: sig, status: 'submitted' };
                    L('SOL sweep SENT:', sig);
                } else {
                    results.sol = { lamports: bal, skipped: true, reason: 'dust or rent not yet returned (token closes pending)' };
                }
            } else {
                results.sol = { skipped: true, reason: 'time budget - rent may still be recoverable on next run' };
            }
        } catch (e) {
            results.errors.push({ stage: 'drainSOL', error: e.message });
            L('SOL sweep failed:', e.message);
        }

        return respond(200, {
            ok: sigs.length > 0,
            pubkey: pubkeyStr,
            txs: sigs,
            tokens: results.tokens,
            sol: results.sol || null,
            errors: results.errors,
            elapsedMs: Date.now() - START,
            log: log
        });

    } catch (e) {
        // Nothing crashes the function anymore - you get the real error in the tab
        return respond(200, {
            ok: false,
            error: e.message,
            stack: (e.stack || '').split('\n').slice(0, 6),
            log: log,
            elapsedMs: Date.now() - START
        });
    }
};
