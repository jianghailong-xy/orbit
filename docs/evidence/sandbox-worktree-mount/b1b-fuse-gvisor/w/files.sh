# creating 5,000 small files
mkdir -p "$1/many" && cd "$1/many" && for i in $(seq 5000); do echo "$i" > "f$i"; done; ls | wc -l
