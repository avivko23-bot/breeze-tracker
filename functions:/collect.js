{\rtf1\ansi\ansicpg1252\cocoartf2758
\cocoatextscaling0\cocoaplatform0{\fonttbl\f0\fnil\fcharset0 Menlo-Regular;}
{\colortbl;\red255\green255\blue255;\red0\green0\blue0;}
{\*\expandedcolortbl;;\csgray\c0;}
\margl1440\margr1440\vieww11520\viewh8400\viewkind0
\pard\tx560\tx1120\tx1680\tx2240\tx2800\tx3360\tx3920\tx4480\tx5040\tx5600\tx6160\tx6720\pardirnatural\partightenfactor0

\f0\fs22 \cf2 \CocoaLigature0 ```javascript\
// functions/collect.js\
const collectHandler = async (request) => \{\
  // 1. Get query parameters from the <img> src request\
  const params = new URL(request.url).searchParams;\
  const dataParam = params.get('data');\
  const source = params.get('src') || 'unknown';\
\
  if (!dataParam) \{\
    return new Response('No data found', \{ status: 400 \});\
  \}\
\
  try \{\
    // 2. Decode the Base64 string\
    const payload = JSON.parse(atob(dataParam));\
    \
    console.log(`Received Data from $\{source\}:`, payload);\
\
    // 3. LOGIC TO SAVE DATA (Choose one of these options)\
    \
    // OPTION A: Save to a Database (e.g., Supabase, Firebase, AWS \
DynamoDB)\
    // Example using a simple fetch to a DB service:\
    /*\
    await fetch('https://your-database-api.com/insert', \{\
      method: 'POST',\
      body: JSON.stringify(payload)\
    \});\
    */\
\
    // OPTION B: Save to Netlify Database (if enabled via plugin)\
    // Example using Netlify Functions + Supabase:\
    /*\
    const \{ data, error \} = await supabase.from('logs').insert([payload]);\
    if (error) throw error;\
    */\
\
    // 4. Return a response (optional for image beacons, but good for \
debugging)\
    return new Response('Data Collected', \{ status: 200 \});\
\
  \} catch (e) \{\
    console.error('Error processing payload:', e);\
    return new Response('Error decoding data', \{ status: 500 \});\
  \}\
\};\
\
export default collectHandler;\
```\
}