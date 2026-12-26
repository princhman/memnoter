# Synthetic speech for the lecture smoke test: a lecturer and a short chat.
param([Parameter(Mandatory)][string]$Path)
Add-Type -AssemblyName System.Speech
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono')
$lecturer = 'Microsoft David Desktop'
$student = 'Microsoft Zira Desktop'
$speech = New-Object System.Speech.Synthesis.PromptBuilder
function Say($voice, $text) {
  $speech.StartVoice($voice)
  $speech.AppendText($text)
  $speech.EndVoice()
  $speech.AppendBreak([TimeSpan]::FromMilliseconds(500))
}
Say $lecturer 'Today we continue with sorting algorithms. The main idea of merge sort is to divide the list into two halves, sort each half, and then merge the two sorted halves into one.'
Say $lecturer 'Merging takes linear time, because we only ever compare the front element of each half. The recursion has logarithmic depth, so the total cost is n log n.'
Say $student 'Did you finish the homework for tomorrow? I was stuck on the second question for the whole evening.'
Say $student 'I also could not open the worksheet, so I had to ask a friend to send it to me again.'
Say $lecturer 'No, not yet.'
Say $student 'We could do it together after lunch. I already have some notes about the first part.'
Say $student 'Bring your laptop, because the printer in the library has been broken since last week.'
Say $lecturer 'Quick sort works differently. We choose a pivot element, and we partition the list into the smaller and the larger elements.'
Say $lecturer 'On average it also costs n log n, but a bad pivot gives a quadratic running time. That is why we usually choose the pivot at random.'
$synthesizer = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synthesizer.SetOutputToWaveFile($Path, $format)
$synthesizer.Speak($speech)
$synthesizer.Dispose()
