{\rtf1\ansi\ansicpg1252\cocoartf2758
\cocoatextscaling0\cocoaplatform0{\fonttbl\f0\fnil\fcharset0 Menlo-Regular;}
{\colortbl;\red255\green255\blue255;\red0\green0\blue0;}
{\*\expandedcolortbl;;\csgray\c0;}
\margl1440\margr1440\vieww11520\viewh8400\viewkind0
\pard\tx560\tx1120\tx1680\tx2240\tx2800\tx3360\tx3920\tx4480\tx5040\tx5600\tx6160\tx6720\pardirnatural\partightenfactor0

\f0\fs22 \cf2 \CocoaLigature0 ```javascript\
// functions/route.js\
export default async function handler(req, res) \{\
  // This endpoint expects a GET request with query params like \
?data=...&src=...\
  const params = new URL(req.url).searchParams;\
  const dataParam = params.get('data');\
  const source = params.get('src') || 'unknown';\
\
  if (!dataParam) \{\
    return res.status(400).json(\{ error: 'No data found' \});\
  \}\
\
  try \{\
    // Decode Base64\
    const payload = JSON.parse(atob(dataParam));\
    \
    console.log(`Fallback Received from $\{source\}:`, payload);\
\
    // OPTIONAL: Save to DB or send email here\
    \
    return res.status(200).json(\{ success: true \});\
  \} catch (e) \{\
    console.error('Route Error:', e);\
    return res.status(500).json(\{ error: 'Decode failed' \});\
  \}\
\}\
```}