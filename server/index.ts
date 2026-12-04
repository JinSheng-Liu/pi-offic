import { startServer } from './api.ts'

const port = Number(process.env.PORT || 5173)
startServer({ port })
console.log(`Pi DOCX Studio running at http://127.0.0.1:${port}`)
