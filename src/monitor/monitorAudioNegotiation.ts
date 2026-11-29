interface SDPLine { text: string; ending: string }

function upsertParameter(parameters: string, name: string): string {
  const result: string[] = [];
  let found = false;
  for (const parameter of parameters.split(';')) {
    const key = parameter.trim().split('=', 1)[0].trim().toLowerCase();
    if (key !== name) { result.push(parameter); continue; }
    if (!found) result.push(`${parameter.match(/^[ \t]*/)?.[0] ?? ''}${name}=1`);
    found = true;
  }
  if (!found) {
    if (result.length === 1 && !result[0].trim()) result[0] = `${name}=1`;
    else if (!result.at(-1)?.trim()) result[result.length - 1] = `${name}=1`;
    else result.push(`${name}=1`);
  }
  return result.join(';');
}

/** UA compatibility workaround for RFC7587's independent directional parameters.
 * Applying this to generated local SDP before SLD deviates from JSEP 5.4/5.5.
 * Keep the original for guarded fallback; never rewrite received remote preferences. */
export function preserveMonitorOpusStereo(sdp: string, type: 'offer' | 'answer'): string {
  const parts = sdp.split(/(\r\n|\n|\r)/);
  const sections: SDPLine[][] = [[]];
  for (let i = 0; i < parts.length; i += 2) {
    const line = { text: parts[i], ending: parts[i + 1] ?? '' };
    if (!line.text && !line.ending && i === parts.length - 1) continue;
    if (line.text.startsWith('m=')) sections.push([]);
    sections.at(-1)!.push(line);
  }
  const directions = (lines: readonly SDPLine[]) => lines.map(line => /^a=(sendrecv|sendonly|recvonly|inactive)$/.exec(line.text)?.[1])
    .filter((direction): direction is string => direction !== undefined);
  const sessionDirections = directions(sections[0]);
  if (sessionDirections.length > 1) return sdp;
  const ending = sections.flat().find(line => line.ending)?.ending ?? '\r\n';
  const name = type === 'offer' ? 'sprop-stereo' : 'stereo';
  for (const section of sections.slice(1)) {
    const media = /^m=audio[ \t]+(\d+)(?:\/\d+)?[ \t]+\S+[ \t]+(.+)$/.exec(section[0].text);
    if (!media || Number(media[1]) === 0) continue;
    const sectionDirections = directions(section);
    if (sectionDirections.length > 1) continue;
    const direction = sectionDirections[0] ?? sessionDirections[0] ?? 'sendrecv';
    if (direction === 'inactive' || direction === (type === 'offer' ? 'recvonly' : 'sendonly')) continue;
    const advertised = new Set(media[2].trim().split(/[ \t]+/));
    const maps = section.filter(line => /^a=rtpmap:\d+[ \t]+opus\/48000\/2[ \t]*$/i.test(line.text));
    for (const map of maps) {
      const payload = /^a=rtpmap:(\d+)/i.exec(map.text)![1];
      if (!advertised.has(payload) || Number(payload) > 127) continue;
      const mappingPrefix = new RegExp(`^a=rtpmap:${payload}(?:[ \\t]|$)`, 'i');
      const formatPrefix = new RegExp(`^a=fmtp:${payload}(?:[ \\t]|$)`, 'i');
      const formats = section.filter(line => formatPrefix.test(line.text));
      // Do not guess precedence for malformed duplicate codec declarations.
      if (section.filter(line => mappingPrefix.test(line.text)).length !== 1 || formats.length > 1) continue;
      if (formats.length) {
        const format = /^(a=fmtp:\d+[ \t]+)(.*)$/i.exec(formats[0].text);
        if (format) formats[0].text = format[1] + upsertParameter(format[2], name);
      } else {
        const previousEnding = map.ending;
        if (!previousEnding) map.ending = ending;
        section.splice(section.indexOf(map) + 1, 0, { text: `a=fmtp:${payload} ${name}=1`, ending: previousEnding });
      }
    }
  }
  return sections.flat().map(line => line.text + line.ending).join('');
}
