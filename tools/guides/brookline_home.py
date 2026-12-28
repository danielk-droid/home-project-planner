"""Brookline planner home page, made from the Newton index.html so both towns keep the same features.

Every replacement must match, and no Newton or City wording may remain, so an edit to
index.html that Brookline has not accounted for stops the build."""
import re

def page(src, strip, fail, base):
    town = 'Town of Brookline'
    guides = [("brookline-building-permit", "Building permits"), ("brookline-building-permit-fees", "Permit fees"),
              ("brookline-setbacks-height-floor-area", "Setbacks, height and floor area"), ("brookline-adu-rules", "ADUs"),
              ("brookline-decks-porches", "Decks and porches"), ("brookline-tree-removal-permit", "Tree permits"),
              ("brookline-demolition-review", "Demolition review")]
    links = " · ".join(f'<a href="/brookline/{s}/">{t}</a>' for s, t in guides)
    subs = [
        ('<html lang="en">', '<html lang="en" class="town-brookline" data-town="brookline">'),
        ('content="#303b29"', 'content="#1c4a32"'),
        (f'<link rel="canonical" href="{base}/">', f'<link rel="canonical" href="{base}/brookline/">'),
        (f'property="og:url" content="{base}/"', f'property="og:url" content="{base}/brookline/"'),
        (f'"url":"{base}/"', f'"url":"{base}/brookline/"'),
        ('href="favicon.svg"', 'href="/favicon.svg"'), ('src="ui-theme.js"', 'src="/ui-theme.js"'),
        ('src="assets/', 'src="/assets/'), ('src="app.js"', 'src="/app.js"'),
        ('permits, and City reviews', 'permits, and Town reviews'), ('permits or City approvals', 'permits or Town approvals'),
        ("what to confirm with the City, and what to do next. HPP is independent and can't approve anything; only the City can.",
         "what to confirm with the Town, and what to do next. HPP is independent and can't approve anything; only the Town can."),
        ("Front setbacks always go to the City to confirm", "Front setbacks always go to the Town to confirm"),
        ('<a href="https://www.newtonma.gov/government/information-technology/gis" target="_blank" rel="noopener noreferrer">City of Newton GIS ↗</a>',
         '<a href="https://maps.brooklinema.gov/" target="_blank" rel="noopener noreferrer">Town of Brookline maps ↗</a>'),
        ("predict what the City will approve", "predict what the Town will approve"),
        ('<a href="https://www.newtonma.gov/government/planning" target="_blank" rel="noopener noreferrer">City Planning &amp; Development ↗</a>',
         '<a href="https://www.brooklinema.gov/172/Building" target="_blank" rel="noopener noreferrer">Brookline Building Department ↗</a>'),
        ("Historic districts, drainage, wetlands, and flood zones can add steps. If a City map", "Historic districts, trees, stormwater, wetlands, and flood zones can add steps. If a Town map"),
        ('<a href="https://www.newtonma.gov/government/planning/historic-preservation" target="_blank" rel="noopener noreferrer">City Historic Preservation ↗</a>',
         '<a href="https://www.brooklinema.gov/907/Local-Historic-Districts" target="_blank" rel="noopener noreferrer">Brookline historic districts ↗</a>'),
        (re.compile(r'(<strong>Planning guides:</strong> ).*?(</p>)'), lambda m: m[1] + links + ' · <a href="/brookline/guides/">All guides</a>' + m[2]),
        ("a replacement for the City or", "a replacement for the Town or"),
        ("with a link to the City source it comes from", "with a link to the official source it comes from"),
        ("in the City's records", "in the Town's records"),
        ("It uses three things: City property data", "It uses three things: Town property data"),
        ("in the City's map data", "in the Town's map data"),
        ("wetlands, flood zones, streams, and historic districts.</p></article>", "wetlands, flood zones, streams, and historic districts. Streams and the year built come from state records.</p></article>"),
        ("and check with the City.", "and check with the Town."),
        # Privacy: name every service the browser really contacts for Brookline.
        ("property information returned by Newton GIS,", "property information returned by the Town and State map services,"),
        ("The property address is sent directly from your browser to City of Newton GIS services for property resolution;",
         "The property address is sent directly from your browser to the Town of Brookline's map service. The lot's outline and parcel number are then sent to MassGIS, the State's map service hosted by Esri, to check for streams and find the year built;"),
        ("are sent directly from your browser to City of Newton GIS services so HPP", "are sent directly from your browser to Town of Brookline and MassGIS map services so HPP"),
        ('(for example, "deck")', '(for example, "brookline_deck")'),
        ("review by Newton officials", "review by Brookline officials"),
        ("References to Newton departments", "References to Brookline departments"), ("HPP speaks for the City.", "HPP speaks for the Town."),
        ("including Vercel, Newton GIS, and Google Cloud", "including Vercel, Town of Brookline maps, MassGIS (hosted by Esri), and Google Cloud"),
        ("<b>City / planning professional</b>", "<b>Town / planning professional</b>"),
        ('<a href="/guides/">Planning guides</a>', '<a href="/brookline/guides/">Planning guides</a>'),
        ("Property data: City of Newton GIS.", "Property data: Town of Brookline and MassGIS."),
        ("HOME PROJECT PLANNER / NEWTON", "HOME PROJECT PLANNER / BROOKLINE"), ("NEWTON HOME PROJECT PLANNING", "BROOKLINE HOME PROJECT PLANNING"),
        ("City of Newton", town), ("Newton", "Brookline"),
    ]
    head, body = src.split(strip)
    out = head + "@@STRIP@@" + body
    for old, new in subs:
        done = old.sub(new, out) if hasattr(old, "sub") else out.replace(old, new)
        if done == out: fail(f"brookline home: index.html no longer contains {old!r}")
        out = done
    # The feedback form sends this exact value to a server allowlist shared by both towns.
    left = re.search(r".{30}(newton(?!-colonial\.svg)|\bCity\b(?!/planning professional\")).{30}", out, re.I)
    if left: fail("brookline home: leftover wording: " + left[0])
    if re.search(r'(?:src|href)="(?![/#]|https:)', out): fail("brookline home: relative link would break under /brookline/")
    new_strip = strip.replace(' aria-current="page"', "").replace('href="/brookline/"', 'href="/brookline/" aria-current="page"')
    return out.replace("@@STRIP@@", new_strip).replace("<head>", "<head>\n<!-- Generated from index.html by tools/guides/brookline_home.py; do not edit. -->", 1)
