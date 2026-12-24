# Read-only IOKit probe, run with the system Ruby and its standard library.
require 'fiddle/import'
require 'json'

module AppleSMC
  extend Fiddle::Importer
  dlload '/System/Library/Frameworks/IOKit.framework/IOKit'
  extern 'void *IOServiceMatching(const char *)'
  extern 'unsigned int IOServiceGetMatchingService(unsigned int, void *)'
  extern 'int IOServiceOpen(unsigned int, unsigned int, unsigned int, void *)'
  extern 'int IOObjectRelease(unsigned int)'
  extern 'int IOServiceClose(unsigned int)'
  extern 'int IOConnectCallStructMethod(unsigned int, unsigned int, void *, size_t, void *, void *)'

  def self.with_connection
    task = Fiddle::Pointer.new(Fiddle::Handle::DEFAULT['mach_task_self_'])[0, 4].unpack1('L')
    handle = [0].pack('L')
    %w[AppleSMC AppleSMCKeysEndpoint].each do |name|
      service = IOServiceGetMatchingService(0, IOServiceMatching(name))
      next if service.zero?
      result = IOServiceOpen(service, task, 0, handle)
      IOObjectRelease(service)
      next unless result.zero?
      connection = handle.unpack1('L')
      begin
        return yield(connection)
      ensure
        IOServiceClose(connection)
      end
    end
    {}
  end

  FORMATS = {
    'flt' => [4, 'e', 1],       # little-endian IEEE-754
    'sp78' => [2, 's>', 256.0], # signed 8.8 fixed point, big-endian
    'fpe2' => [2, 'n', 4.0],    # unsigned 14.2 fixed point, big-endian
    'ui8' => [1, 'C', 1]
  }.freeze

  # SMCParamStruct is 80 bytes on both supported ABIs. Selector 2 returns
  # the key metadata (command 9) or bytes (command 5) in the same layout.
  def self.request(connection, key, command, size = 0)
    input = "\0".b * 80
    input[0, 4] = [key.unpack1('N')].pack('L')
    input[28, 4] = [size].pack('L')
    input.setbyte(42, command)
    output = "\0".b * 80
    length = [output.bytesize].pack('J')
    status = IOConnectCallStructMethod(connection, 2, input, input.bytesize, output, length)
    output if status.zero? && length.unpack1('J') == output.bytesize && output.getbyte(40).zero?
  end

  def self.read_key(connection, key)
    info = request(connection, key, 9)
    return unless info
    size = info[28, 4].unpack1('L')
    type = [info[32, 4].unpack1('L')].pack('N').strip
    expected_size, format, scale = FORMATS[type]
    return unless size == expected_size
    data = request(connection, key, 5, size)
    data[48, size].unpack1(format) / scale if data
  end

  def self.temperature(read, keys, minimum: 0)
    values = keys.map(&read).compact.select { |value| value > 0 && value.between?(minimum, 130) }
    values.max&.round(1)
  end

  def self.sensors(read)
    # Prefer the CPU die average. Otherwise use the hottest available probe
    # in each group. The names differ across Intel and Apple Silicon models.
    cpu = temperature(read, %w[TCMb]) || temperature(read, %w[TC0D TC0P Tp01 Tp05 Tp09 Tp04 Tp0C Te05])
    # Parked Apple Silicon GPU clusters return fixed low values (e.g. 5.7 C).
    # Apply the die-sensor plausibility floor from oshi/oshi#3531 only to those keys.
    gpu_die = temperature(read, %w[Tg05 Tg0D Tg0f Tg0j Tg0K Tg0L Tg0G Tg1U Tg0U], minimum: 15)
    gpu = [gpu_die, temperature(read, %w[TG0D TG0P])].compact.max
    battery = temperature(read, %w[TB0T TB1T TB2T])
    count = read.call('FNum')
    if count.is_a?(Integer) && count.between?(1, 16)
      speeds = (0...count).map { |index| read.call('F%XAc' % index) }.compact
      fan = speeds.select { |rpm| rpm.between?(0, 100_000) }.max&.round
    end
    { cpu_temp_c: cpu, gpu_temp_c: gpu, battery_temp_c: battery, fan_rpm: fan }.compact
  end
end

if __FILE__ == $PROGRAM_NAME
  readings = AppleSMC.with_connection do |connection|
    AppleSMC.sensors(->(key) { AppleSMC.read_key(connection, key) })
  end
  puts JSON.generate(readings)
end
