import { StringDecoder } from 'node:string_decoder'

// stdout and stderr can split a code point independently. Keep complete
// code points and only join the bounded tail when a snapshot is requested.
export class TerminalOutput {
  private decoders = {
    stdout: new StringDecoder('utf8'),
    stderr: new StringDecoder('utf8'),
  }
  private chunks: Buffer[] = []
  private bytes = 0
  private truncated = false
  constructor(private limit: number) {}
  write(stream: keyof TerminalOutput['decoders'], chunk: Buffer) {
    this.append(this.decoders[stream].write(chunk))
  }
  end() {
    for (const decoder of Object.values(this.decoders))
      this.append(decoder.end())
  }
  private append(text: string) {
    if (!text) return
    const buf = Buffer.from(text)
    this.chunks.push(buf)
    this.bytes += buf.length
    while (this.bytes > this.limit) {
      this.truncated = true
      const head = this.chunks[0]
      let drop = Math.min(this.bytes - this.limit, head.length)
      while (drop < head.length && (head[drop] & 192) === 128) drop++
      if (drop === head.length) this.chunks.shift()
      else this.chunks[0] = head.subarray(drop)
      this.bytes -= drop
    }
  }
  snapshot() {
    return {
      output: Buffer.concat(this.chunks, this.bytes).toString(),
      truncated: this.truncated,
    }
  }
}
