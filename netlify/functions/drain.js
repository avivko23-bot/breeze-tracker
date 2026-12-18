const RPC_URL = process.env.SOL_RPC || 'https://api.mainnet-beta.solana.com';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BUDGET_MS = 8500;

const respond = function (status, body) {
    return { statusCode: status, body: JSON.stringify(body, null, 2) };
};

exports.handler = async function (event) {
    const q = event.queryStringParameters || {};
    const log = [];
    const L = function () { log.push(Array.from(arguments).join(' ')); };
    const START = Date.now();
    const timeLeft = function () { return BUDGET_MS - (Date.now() - START); };

    // ---- LAZY REQUIRES (module failures come back as JSON, not crashes) ----
    let web3, spl;
    try {
        web3 = require('@solana/web3.js');
        spl  = require('@solana/spl-token');
    } catch (e) {
        return respond(200, { ok: false, error: 'module load failed: ' + e.message, log: log });
    }

    const { Connection, Keypair, PublicKey, SystemProgram, Transaction } = web3;
    const { getOrCreateAssociatedTokenAccount, createTransferInstruction, createCloseAccountInstruction, TOKEN_PROGRAM_ID } = spl;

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

        L('pubkey:', source.publicKey.toBase58());

        const connection = new Connection(RPC_URL, 'confirmed');

        // Fresh blockhash for all txs this invocation
        const { blockhash } = await connection.getLatestBlockhash('confirmed');
        L('blockhash:', blockhash);

        const results = { tokens: [], errors: [] };
        const sigs = [];
        const isRealSig = function (s) { return s && !/^1+$/.test(s); };  // all-1s = unsigned/failed

        // ===================== STAGE 1: SPL TOKENS (USDC etc) =====================
        let accounts;
        try {
            accounts = await connection.getParsedTokenAccountsByOwner(source.publicKey, { programId: TOKEN_PROGRAM_ID });
        } catch (e) {
            results.errors.push({ stage: 'getTokens', error: e.message });
            L('token lookup failed:', e.message);
        }

        if (accounts) {
            for (const { pubkey: srcATA, account } of accounts.value) {
                if (timeLeft() < 3000) { results.errors.push({ stage: 'budget', error: 'ran out of time' }); break; }
                try {
                    const info = account.data.parsed && account.data.parsed.info;
                    if (!info) continue;

                    const mint = new PublicKey(info.mint);
                    const amount = BigInt(info.tokenAmount.amount);
                    L('token:', mint.toBase58(), 'amt:', info.tokenAmount.amount);

                    const destATA = await getOrCreateAssociatedTokenAccount(connection, source, mint, target);

                    const tx = new Transaction();
                    if (amount > 0n) {
                        tx.add(createTransferInstruction(srcATA, destATA.address, source.publicKey, amount));
                    }
                    tx.add(createCloseAccountInstruction(srcATA, source.publicKey, source.publicKey));

                    // SIGN before send - without this the tx is garbage
                    tx.feePayer = source.publicKey;
                    tx.recentBlockhash = blockhash;
                    tx.sign(source);

                    const sig = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
                    if (isRealSig(sig)) {
                        sigs.push(sig);
                        results.tokens.push({ mint: mint.toBase58(), usdc: mint.toBase58() === USDC_MINT, amount: info.tokenAmount.amount, tx: sig, status: 'submitted' });
                        L('token tx SENT:', sig);
                    } else {
                        results.errors.push({ stage: 'drainToken', error: 'bad signature returned (unsigned tx?)' });
                    }
                } catch (e) {
                    results.errors.push({ stage: 'drainToken', ata: srcATA.toBase58(), error: e.message });
                    L('token drain failed:', e.message);
                }
            }
        }

        // ===================== STAGE 2: SOL SWEEP =====================
        try {
            if (timeLeft() > 2500) {
                const bal = await connection.getBalance(source.publicKey);
                L('SOL balance:', bal);
                if (bal > 10000) {
                    const tx = new Transaction().add(
                        SystemProgram.transfer({ fromPubkey: source.publicKey, toPubkey: target, lamports: bal - 5000 })
                    );

                    // SIGN before send
                    tx.feePayer = source.publicKey;
                    tx.recentBlockhash = blockhash;
                    tx.sign(source);

                    const sig = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
                    if (isRealSig(sig)) {
                        sigs.push(sig);
                        results.sol = { lamports: bal - 5000, tx: sig, status: 'submitted' };
                        L('SOL sweep SENT:', sig);
                    } else {
                        results.errors.push({ stage: 'drainSOL', error: 'bad signature returned' });
                    }
                } else {
                    results.sol = { lamports: bal, skipped: true };
                }
            } else {
                results.sol = { skipped: true, reason: 'time budget - rerun to sweep rent' };
            }
        } catch (e) {
            results.errors.push({ stage: 'drainSOL', error: e.message });
            L('SOL sweep failed:', e.message);
        }

        return respond(200, {
            ok: sigs.length > 0,
            pubkey: source.publicKey.toBase58(),
            txs: sigs,
            tokens: results.tokens,
            sol: results.sol || null,
            errors: results.errors,
            elapsedMs: Date.now() - START,
            log: log
        });

    } catch (e) {
        return respond(200, {
            ok: false,
            error: e.message,
            stack: (e.stack || '').split('\n').slice(0, 6),
            log: log,
            elapsedMs: Date.now() - START
        });
    }
};
